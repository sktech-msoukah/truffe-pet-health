// Page access decision and object resolution (CL-21, D12) [FR-212] [NFR-013] [NFR-014]: a pure decision with an injected
// clock, then the resolution chain (imports -> vault rendition of the deterministic originals document, or the vault source).

import { HeadObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetDocumentsS3 } from '../documents/storage.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { pageDecision, resolvePageObject } from './page-access.ts';
import {
  FILE1,
  IMPORT,
  PAGE_REF,
  REPORTER,
  feedbackItem,
  reportItem,
  serve,
} from './test-helpers.ts';

const T0 = Date.parse('2026-12-20T08:00:00.000Z');
const UNTIL = new Date(T0 + 30 * 86_400_000).toISOString();
const at = (ms: number): Date => new Date(ms);
const SUPPORT = ['support'];

describe('pageDecision', () => {
  const open = (over: Record<string, unknown> = {}) =>
    reportItem({ pagePermissionUntil: UNTIL, ...over });

  it('[FR-212] at 30 days minus 1 second the page is allowed', () => {
    expect(pageDecision(open(), SUPPORT, at(T0 + 30 * 86_400_000 - 1000))).toBe('allowed');
  });

  it('[FR-212] at exactly 30 days (strict) and at 30 days plus 1 second the permission has ended', () => {
    expect(pageDecision(open(), SUPPORT, at(T0 + 30 * 86_400_000))).toBe('page_permission_ended');
    expect(pageDecision(open(), SUPPORT, at(T0 + 30 * 86_400_000 + 1000))).toBe(
      'page_permission_ended',
    );
  });

  it('[FR-212] no permission given (box not ticked) is no_page_permission', () => {
    const item = reportItem();
    delete item.pagePermissionUntil;
    expect(pageDecision(item, SUPPORT, at(T0 + 1000))).toBe('no_page_permission');
  });

  it('[FR-212] a general report has no page: no_page_permission', () => {
    expect(pageDecision(feedbackItem(), SUPPORT, at(T0 + 1000))).toBe('no_page_permission');
  });

  it('[FR-212] resolving ends the permission even before its date', () => {
    const resolved = open({ status: 'resolved', resolvedAt: '2026-12-21T08:00:00.000Z' });
    delete resolved.pagePermissionUntil;
    expect(pageDecision(resolved, SUPPORT, at(T0 + 1000))).toBe('page_permission_ended');
    expect(pageDecision(open({ status: 'resolved' }), SUPPORT, at(T0 + 1000))).toBe(
      'page_permission_ended',
    );
  });

  it('[FR-212] only the support role may view the page (admin and rules-editor never)', () => {
    for (const roles of [['admin'], ['rules-editor'], ['admin', 'rules-editor'], []]) {
      expect(pageDecision(open(), roles, at(T0 + 1000))).toBe('no_page_permission');
    }
    expect(pageDecision(open(), ['admin', 'support'], at(T0 + 1000))).toBe('allowed');
  });
});

describe('resolvePageObject', () => {
  const ddb = mockClient(DynamoDBDocumentClient);
  const s3 = mockClient(S3Client);
  const NOW = new Date('2026-12-26T09:00:00.000Z');
  const ORIGINALS_DOC = idFromKey(REPORTER, 'document', `imp-${IMPORT}-${FILE1}`);
  const UPLOAD_KEY = `imports/${REPORTER}/${IMPORT}/${FILE1}/pages/2.webp`;
  const VAULT_KEY = `vault/${REPORTER}/${ORIGINALS_DOC}/pages/2.webp`;
  const doc = (id: string, over: Record<string, unknown> = {}) => ({
    PK: `USER#${REPORTER}`,
    SK: `DOC#${id}`,
    entityType: 'Document',
    ownerId: REPORTER,
    status: 'available',
    ...over,
  });
  const notThere = (status: number) =>
    Object.assign(new Error('x'), {
      name: status === 404 ? 'NotFound' : 'Forbidden',
      $metadata: { httpStatusCode: status },
    });
  const headKeys = () => s3.commandCalls(HeadObjectCommand).map((c) => c.args[0].input.Key);

  beforeEach(() => {
    ddb.reset();
    s3.reset();
    resetDocClient();
    resetDocumentsS3();
    process.env.MAIN_TABLE_NAME = 'main';
    process.env.DOCUMENTS_BUCKET = 'docs';
  });
  afterEach(() => expectAllCommandsSafe(ddb));

  it('[FR-212] the upload page is used while it exists (one HeadObject, no table read)', async () => {
    serve(ddb, []);
    s3.on(HeadObjectCommand).resolves({});
    expect(await resolvePageObject(reportItem(), NOW)).toBe(UPLOAD_KEY);
    expect(headKeys()).toEqual([UPLOAD_KEY]);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[FR-212] upload page gone after confirm with keep: the vault page of the deterministic originals document', async () => {
    serve(ddb, [doc(ORIGINALS_DOC)]);
    s3.on(HeadObjectCommand)
      .rejects(notThere(403))
      .on(HeadObjectCommand, { Key: VAULT_KEY })
      .resolves({});
    expect(await resolvePageObject(reportItem(), NOW)).toBe(VAULT_KEY);
    expect(headKeys()).toEqual([UPLOAD_KEY, VAULT_KEY]);
    // the document is read directly: no META (IMPORT#) read
    const reads = ddb.commandCalls(GetCommand).map((c) => c.args[0].input.Key);
    expect(reads).toEqual([{ PK: `USER#${REPORTER}`, SK: `DOC#${ORIGINALS_DOC}` }]);
  });

  it('[FR-212] without keep (no originals document) the page is unavailable; no ListBucket is ever used', async () => {
    serve(ddb, []);
    s3.on(HeadObjectCommand).rejects(notThere(404));
    expect(await resolvePageObject(reportItem(), NOW)).toBeUndefined();
    expect(headKeys()).toEqual([UPLOAD_KEY]);
    expect(s3.commandCalls(ListObjectsV2Command)).toHaveLength(0);
  });

  it('[FR-212] the vault document deleted (or not available) makes the page unavailable', async () => {
    s3.on(HeadObjectCommand).rejects(notThere(403));
    for (const status of ['deleting', 'processing']) {
      serve(ddb, [doc(ORIGINALS_DOC, { status })]);
      expect(await resolvePageObject(reportItem(), NOW)).toBeUndefined();
    }
    // the document is there but its vault page is not
    serve(ddb, [doc(ORIGINALS_DOC)]);
    expect(await resolvePageObject(reportItem(), NOW)).toBeUndefined();
  });

  it('[FR-212] a vault source reads the vault document directly', async () => {
    const DOCID = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
    const report = reportItem({ importRef: { ...PAGE_REF, source: 'vault', docId: DOCID } });
    serve(ddb, [doc(DOCID)]);
    s3.on(HeadObjectCommand).resolves({});
    expect(await resolvePageObject(report, NOW)).toBe(`vault/${REPORTER}/${DOCID}/pages/2.webp`);
    expect(headKeys()).toEqual([`vault/${REPORTER}/${DOCID}/pages/2.webp`]);
    // deleted by the user after allowing the page
    serve(ddb, []);
    expect(await resolvePageObject(report, NOW)).toBeUndefined();
  });

  it('[FR-212] another S3 failure is a 503, not "page unavailable"', async () => {
    serve(ddb, []);
    s3.on(HeadObjectCommand).rejects(
      Object.assign(new Error('boom'), {
        name: 'InternalError',
        $metadata: { httpStatusCode: 500 },
      }),
    );
    await expect(resolvePageObject(reportItem(), NOW)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});
