// `GET /v1/admin/feedback/{userId}/{feedbackId}` [US-072] [FR-212] [FR-194] [NFR-013] [NFR-014] (CL-20, CL-23).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FB,
  NOW,
  REPORTER,
  SUB,
  auditItemsOf,
  feedbackItem,
  itemPath,
  makeFeedbackCall,
  profile,
  reportItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeFeedbackCall(handler);
const audits = () => auditItemsOf(ddb.commandCalls(PutCommand));

beforeEach(() => {
  ddb.reset();
  setupFeedbackTest(['support']);
  serveFeedback(ddb, [
    profile(),
    feedbackItem(),
    reportItem({ __id: '01JH8Z3K6Q2W9V7R5T4N3M2P1G' }),
  ]);
  ddb.on(PutCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('GET /v1/admin/feedback/{userId}/{feedbackId}', () => {
  it('[FR-212] returns the detail with the version as ETag and audits feedback.viewed (category, never the text)', async () => {
    const res = await call('GET', itemPath());
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v1"');
    expect(bodyOf(res)).toMatchObject({
      userId: REPORTER,
      feedbackId: FB,
      category: 'idea',
      status: 'open',
      text: 'Pouvoir exporter le calendrier',
      pagePermission: { state: 'none' },
      canResolve: true,
      canViewPage: false,
      version: 1,
    });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'feedback.viewed',
      actorId: SUB,
      actorRoles: ['support'],
      targetType: 'feedback',
      targetId: `${REPORTER}/${FB}`,
      details: { category: 'idea' },
      createdAt: NOW.toISOString(),
    });
    expect(JSON.stringify(audits()[0])).not.toContain('exporter');
  });

  it('[FR-212] a report shows the import reference (ids and page), the permission and canViewPage for support', async () => {
    const res = await call('GET', itemPath('01JH8Z3K6Q2W9V7R5T4N3M2P1G'));
    const body = bodyOf(res) as any;
    expect(body.importRef).toEqual({
      importId: '01JH8Z3K6Q2W9V7R5T4N3M2P1A',
      proposalId: '01JH8Z3K6Q2W9V7R5T4N3M2P1D',
      field: 'product',
      page: 2,
    });
    expect(body.pagePermission).toEqual({ state: 'active', until: '2027-01-19T08:00:00.000Z' });
    expect(body.canViewPage).toBe(true);
    expect(audits()[0]).toMatchObject({ details: { category: 'extraction_problem' } });
  });

  it('[FR-212] admin without support sees the text but cannot open the page', async () => {
    setupFeedbackTest(['admin']);
    const res = await call('GET', itemPath('01JH8Z3K6Q2W9V7R5T4N3M2P1G'));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ canResolve: true, canViewPage: false });
  });

  it('[FR-212] a rules editor reads rule errors only: another category is 404 and not audited; it cannot resolve', async () => {
    setupFeedbackTest(['rules-editor']);
    expect((await call('GET', itemPath())).statusCode).toBe(404);
    expect(audits()).toHaveLength(0);
    serveFeedback(ddb, [profile(), feedbackItem({ category: 'rule_error' })]);
    const res = await call('GET', itemPath());
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ canResolve: false, canViewPage: false });
  });

  it('[FR-212] an unknown, expired or purged report is 404 and not audited', async () => {
    expect((await call('GET', itemPath('01JH8Z3K6Q2W9V7R5T4N3M2P9Z'))).statusCode).toBe(404);
    serveFeedback(ddb, [
      profile(),
      feedbackItem({ expiresAt: Math.floor(NOW.getTime() / 1000) - 1, status: 'resolved' }),
    ]);
    expect((await call('GET', itemPath())).statusCode).toBe(404);
    expect(audits()).toHaveLength(0);
  });

  it('[NFR-014] if the audit write fails the answer is 503 with Retry-After and no report data', async () => {
    ddb.on(PutCommand).rejects(new Error('throttled'));
    const res = await call('GET', itemPath());
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.body).not.toContain('exporter');
    expect((bodyOf(res) as any).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('[NFR-013] a caller without a staff role is 404; a malformed id is 400', async () => {
    expect((await call('GET', itemPath(), { claimGroups: [] })).statusCode).toBe(404);
    expect((await call('GET', itemPath('not-an-id'))).statusCode).toBe(400);
    expect((await call('GET', itemPath(FB, 'not-a-user'))).statusCode).toBe(400);
    expect(audits()).toHaveLength(0);
  });

  it('[FR-212] a resolved report cannot be resolved again (canResolve false) and its permission has ended', async () => {
    serveFeedback(ddb, [
      profile(),
      reportItem({
        status: 'resolved',
        resolvedAt: '2026-12-21T08:00:00.000Z',
        resolvedBy: SUB,
        pagePermissionUntil: undefined,
        version: 2,
      }),
    ]);
    const res = await call('GET', itemPath());
    expect(bodyOf(res)).toMatchObject({
      status: 'resolved',
      resolvedBy: SUB,
      pagePermission: { state: 'ended' },
      canResolve: false,
      canViewPage: false,
      version: 2,
    });
  });
});
