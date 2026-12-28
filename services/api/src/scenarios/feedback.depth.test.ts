// Depth suite T028, feedback part [US-072] [FR-211] [FR-212] [NFR-013] [NFR-014]: the REAL feedback routes over ONE in-memory
// table and bucket (007 scenario world), the injected clock, the staff guard on mocked Cognito. Only the presigner is
// stubbed (a local signature in production, the stub records every URL it issues). Never Bedrock, never AWS.
//   report -> permission -> page at 29 d 23 h allowed, at 30 d + 1 s refused, after resolve refused (SC-008-005), every URL
//   audited; resolve race of two staff (one audit entry, no lost update).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { sourceOf } from '../feedback/import-ref.ts';
import { fieldCatalogue, kindOf } from '../imports/proposal-body.ts';
import { proposalIdOf } from '../imports/repository.ts';
import * as W from '../imports/scenarios/world.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import * as D from './depth-world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: W.World;

const DAY = 86_400_000;
const idsOf = (body: unknown): string[] =>
  (body as { items: { feedbackId: string }[] }).items.map((i) => i.feedbackId);

beforeEach(() => {
  world = W.createWorld(ddb, s3);
  W.seedBasics(world);
  D.applyEnv();
  D.installStaff();
  D.bindFeedbackClock(world);
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, cmd: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${cmd.input.Key}?X-Amz-Signature=abc`),
    );
});
afterEach(() => {
  D.unbindFeedbackClock();
  D.restoreEnv();
  W.disposeWorld();
  expectAllCommandsSafe(ddb);
});

interface Reported {
  importId: string;
  feedbackId: string;
  createdAt: string;
  until: string;
  pageKey: string;
}

/** An import in review, then an extraction-problem report of the owner with the page permission box `allowPage`. */
async function reportOnImport(allowPage: boolean, key = W.nextKey()): Promise<Reported> {
  const created = await W.importToReview(world, ['passport-legacy-rabies.png']);
  const proposal = W.proposals(world, created.importId).find((p) =>
    fieldCatalogue(kindOf(p)).some((f) => sourceOf(p, f) !== undefined),
  )!;
  const field = fieldCatalogue(kindOf(proposal)).find((f) => sourceOf(proposal, f) !== undefined)!;
  const source = sourceOf(proposal, field)!;
  const res = await D.feedback('POST', '/v1/feedback', {
    sub: W.SUB,
    headers: { 'idempotency-key': key },
    body: {
      category: 'extraction_problem',
      text: 'Le numero de lot est faux',
      importRef: {
        importId: created.importId,
        proposalId: proposalIdOf(proposal),
        field,
        allowPage,
      },
    },
  });
  expect(res.statusCode).toBe(201);
  return {
    importId: created.importId,
    feedbackId: res.body.feedbackId,
    createdAt: res.body.createdAt,
    until: res.body.pagePermissionUntil,
    pageKey: `imports/${W.SUB}/${created.importId}/${source.fileId}/pages/${String(source.page)}.webp`,
  };
}

const pagePath = (r: Reported): string => `/v1/admin/feedback/${W.SUB}/${r.feedbackId}/page`;
const itemPath = (r: Reported): string => `/v1/admin/feedback/${W.SUB}/${r.feedbackId}`;
const viewPage = (r: Reported, sub = D.STAFF_A) => D.feedback('GET', pagePath(r), { sub });
const pageAudits = () => D.auditEntries(world, 'feedback.page_viewed');
const stored = (r: Reported) => world.table.get(`USER#${W.SUB}`, `FEEDBACK#${r.feedbackId}`)!;

describe('[SC-008-005] [US-072] [FR-212] report -> permission -> page', () => {
  it('allowed until 30 days after the report (strict), refused after, every issued URL audited, none logged in the response of a refusal', async () => {
    const r = await reportOnImport(true);
    expect(r.until).toBe(new Date(Date.parse(r.createdAt) + 30 * DAY).toISOString());
    expect(world.s3.objects.has(r.pageKey)).toBe(true);

    // Right after the report: allowed, 60 s URL on the exact page, no-store, audited.
    const first = await viewPage(r);
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.url).toContain(r.pageKey);
    expect(first.body.expiresAt).toBe(new Date(world.clock.now.getTime() + 60_000).toISOString());
    expect(h.sign.mock.calls.at(-1)![2]).toMatchObject({ expiresIn: 60 });
    expect(pageAudits()).toHaveLength(1);
    expect(pageAudits()[0]).toMatchObject({
      actorId: D.STAFF_A,
      targetType: 'feedback',
      targetId: `${W.SUB}/${r.feedbackId}`,
      details: { category: 'extraction_problem' },
    });

    // 29 days 23 hours: allowed.
    world.clock.set(new Date(Date.parse(r.createdAt) + 29 * DAY + 23 * 3_600_000));
    expect((await viewPage(r)).statusCode).toBe(200);
    expect(pageAudits()).toHaveLength(2);

    // 30 days exactly: the permission is strict (until > now), refused.
    world.clock.set(new Date(Date.parse(r.until)));
    const edge = await viewPage(r);
    expect(edge.statusCode).toBe(404);
    expect(edge.body.details).toMatchObject({ reason: 'page_permission_ended' });

    // 30 days + 1 s: refused, no URL, no audit.
    const signed = h.sign.mock.calls.length;
    world.clock.set(new Date(Date.parse(r.until) + 1_000));
    const late = await viewPage(r);
    expect(late.statusCode).toBe(404);
    expect(late.body.details).toMatchObject({ reason: 'page_permission_ended' });
    expect(late.raw).not.toContain('signed.example');
    expect(h.sign.mock.calls.length).toBe(signed);
    expect(pageAudits()).toHaveLength(2); // exactly the two issued URLs
    // The detail view still works and says the permission ended.
    const detail = await D.feedback('GET', itemPath(r), { sub: D.STAFF_A });
    expect(detail.statusCode).toBe(200);
    expect(detail.body.pagePermission).toMatchObject({ state: 'ended' });
  });

  it('after resolve the page is refused at once, even inside the 30 days; the resolve is audited once', async () => {
    const r = await reportOnImport(true);
    world.clock.advance(2 * DAY);
    expect((await viewPage(r)).statusCode).toBe(200);
    const resolved = await D.feedback('POST', `${itemPath(r)}/resolve`, {
      sub: D.STAFF_A,
      headers: { 'if-match': '"v1"' },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.body).toMatchObject({ status: 'resolved', resolvedBy: D.STAFF_A, version: 2 });
    expect(stored(r).pagePermissionUntil).toBeUndefined();
    const after = await viewPage(r);
    expect(after.statusCode).toBe(404);
    expect(after.body.details).toMatchObject({ reason: 'page_permission_ended' });
    expect(pageAudits()).toHaveLength(1);
    expect(D.auditEntries(world, 'feedback.resolved')).toHaveLength(1);
  });

  it('without the permission box: no page, ever; an admin without the support role never gets the page (404)', async () => {
    const without = await reportOnImport(false);
    expect(without.until).toBeUndefined();
    const refused = await viewPage(without);
    expect(refused.statusCode).toBe(404);
    expect(refused.body.details).toMatchObject({ reason: 'no_page_permission' });

    const withBox = await reportOnImport(true);
    const asAdmin = await viewPage(withBox, D.STAFF_B);
    expect(asAdmin.statusCode).toBe(404);
    expect(asAdmin.raw).not.toContain('signed.example');
    expect(pageAudits()).toHaveLength(0);
    expect(h.sign).not.toHaveBeenCalled();
    // The admin still reads the report itself (text, no page).
    const detail = await D.feedback('GET', itemPath(withBox), { sub: D.STAFF_B });
    expect(detail.statusCode).toBe(200);
  });

  it('a page that no longer exists is page_unavailable and nothing is audited; a user who is not staff gets 404', async () => {
    const r = await reportOnImport(true);
    world.s3.objects.delete(r.pageKey);
    const gone = await viewPage(r);
    expect(gone.statusCode).toBe(404);
    expect(gone.body.details).toMatchObject({ reason: 'page_unavailable' });
    expect(pageAudits()).toHaveLength(0);
    const owner = await D.feedback('GET', pagePath(r), { sub: W.SUB, claimGroups: [] });
    expect(owner.statusCode).toBe(404);
  });

  it('a lost audit write drops the URL: 503, no URL in the response', async () => {
    const r = await reportOnImport(true);
    world.before(
      (c) => c.kind === 'Put' && String((c.input as any).TableName) === 'audit',
      () => {
        throw Object.assign(new Error('audit down'), { name: 'InternalServerError' });
      },
    );
    const res = await viewPage(r);
    expect(res.statusCode).toBe(503);
    expect(res.raw).not.toContain('signed.example');
    expect(pageAudits()).toHaveLength(0);
  });
});

describe('[US-072] [FR-212] resolve race of two staff', () => {
  it("B resolves between A's read and A's transaction: A gets the replay (200), one audit entry, one winner", async () => {
    const r = await reportOnImport(true);
    let bResult: Awaited<ReturnType<typeof D.feedback>> | undefined;
    world.before(
      (c) =>
        c.kind === 'Transact' &&
        ((c.input as any).TransactItems as any[]).some((t) =>
          String(t.Update?.Key?.SK ?? '').startsWith('FEEDBACK#'),
        ),
      async () => {
        bResult = await D.feedback('POST', `${itemPath(r)}/resolve`, {
          sub: D.STAFF_B,
          headers: { 'if-match': '"v1"' },
        });
      },
    );
    const a = await D.feedback('POST', `${itemPath(r)}/resolve`, {
      sub: D.STAFF_A,
      headers: { 'if-match': '"v1"' },
    });
    expect(bResult?.statusCode).toBe(200);
    expect(a.statusCode).toBe(200);
    expect(a.body).toMatchObject({ status: 'resolved', resolvedBy: D.STAFF_B, version: 2 });
    expect(bResult?.body).toMatchObject({ status: 'resolved', resolvedBy: D.STAFF_B, version: 2 });
    const audits = D.auditEntries(world, 'feedback.resolved');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: D.STAFF_B });
    expect(stored(r)).toMatchObject({
      status: 'resolved',
      version: 2,
      GSI2PK: 'FEEDBACK#resolved',
    });
    expect(stored(r).resolvedBy).toBe(D.STAFF_B);
  });

  it('simultaneous resolves under random scheduling: exactly one audit entry and the version moves once', async () => {
    for (const seed of [1, 2, 3]) {
      world.table.rows.clear();
      W.seedBasics(world);
      world.jitter(seed);
      const r = await reportOnImport(false, `race-key-${String(seed).padStart(10, '0')}`);
      const [a, b] = await Promise.all([
        D.feedback('POST', `${itemPath(r)}/resolve`, {
          sub: D.STAFF_A,
          headers: { 'if-match': '"v1"' },
        }),
        D.feedback('POST', `${itemPath(r)}/resolve`, {
          sub: D.STAFF_B,
          headers: { 'if-match': '"v1"' },
        }),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(a.body.status).toBe('resolved');
      expect(b.body.status).toBe('resolved');
      expect(D.auditEntries(world, 'feedback.resolved')).toHaveLength(1);
      expect(stored(r).version).toBe(2);
      expect([D.STAFF_A, D.STAFF_B]).toContain(stored(r).resolvedBy);
    }
    world.jitter(undefined);
  }, 60_000);

  it('a resolve with a stale version is a 409 with the current report and writes nothing', async () => {
    const r = await reportOnImport(false);
    const stale = await D.feedback('POST', `${itemPath(r)}/resolve`, {
      sub: D.STAFF_A,
      headers: { 'if-match': '"v7"' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.details.current).toMatchObject({ status: 'open', version: 1 });
    expect(D.auditEntries(world, 'feedback.resolved')).toHaveLength(0);
    expect(stored(r).status).toBe('open');
  });

  it('resolved reports leave the open inbox and show in the resolved one', async () => {
    const r = await reportOnImport(false);
    const open = await D.feedback('GET', '/v1/admin/feedback', {
      sub: D.STAFF_A,
      query: { status: 'open' },
    });
    expect(open.statusCode).toBe(200);
    expect(idsOf(open.body)).toContain(r.feedbackId);
    await D.feedback('POST', `${itemPath(r)}/resolve`, {
      sub: D.STAFF_A,
      headers: { 'if-match': '"v1"' },
    });
    const afterOpen = await D.feedback('GET', '/v1/admin/feedback', {
      sub: D.STAFF_A,
      query: { status: 'open' },
    });
    expect(idsOf(afterOpen.body)).not.toContain(r.feedbackId);
    const done = await D.feedback('GET', '/v1/admin/feedback', {
      sub: D.STAFF_A,
      query: { status: 'resolved' },
    });
    expect(idsOf(done.body)).toContain(r.feedbackId);
  });
});
