import {
  FeedbackCreatedSchema,
  FeedbackDetailSchema,
  FeedbackPageSchema,
  FeedbackPageUrlSchema,
} from '@truffe-pet-health/shared/api/feedback';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STAFF_BOOTSTRAP_MESSAGE,
  createFeedback,
  ensureDisc2,
  feedbackKey,
  fetchBytes,
  fixedPet,
  fixture,
  getFeedbackDetail,
  getFeedbackPageUrl,
  issueCodes,
  listFeedbackInbox,
  mustReview,
  readFeedbackItem,
  resolveFeedbackItem,
  runImport,
  setStaffRoles,
  spendImportCreate,
  staffBootstrapEnabled,
  staffSub,
  startImports,
  startStaff,
  sub,
  waitForAudit,
  whenFake,
  type ImportsSuite,
  type StaffSession,
} from './helpers.ts';

/**
 * [US-072] [FR-211] [FR-212] [FR-150] [NFR-032] Feedback and "report a problem" on dev with the FAKE extractor (T032,
 * run in T038; CL-30). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1 (OQ-7).
 *
 * Roles are walked in the order that needs the fewest removals (each removal closes within 60 s): rules-editor only,
 * then support only, then admin only. Budget: the main user and the staff user of the run are reused (0 new sign-ups
 * when ai-governance ran first), POST /v1/imports of the main user: 1 (U1), POST /v1/feedback: 7 (limit 10 per hour).
 * The feedback items belong to the main user and leave with its account purge at the end of the run (no user-side delete).
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) {
  console.warn('[T032] US-072 acceptance skipped: set RUN_ACCEPTANCE=1.');
} else if (!bootstrapped) {
  console.warn(`[T032] US-072 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);
}

describe.skipIf(!enabled || !bootstrapped)(
  'US-072 feedback and report a problem acceptance (dev, fake extractor)',
  { timeout: 600_000 },
  () => {
    let suite: ImportsSuite;
    let staff: StaffSession;
    let rexId = '';
    const mode = () => suite?.mode;
    const owner = () => sub(suite.s);

    let importId = '';
    let proposalId = '';
    let field = '';
    let ideaId = '';
    let ruleId = '';
    let reportAllowedId = '';
    let reportDeniedId = '';
    let reportAdminId = '';

    const report = (allowPage: boolean, text: string) => ({
      category: 'extraction_problem',
      text,
      context: { screen: '/app/imports/:id/review' },
      importRef: { importId, proposalId, field, allowPage },
    });

    beforeAll(async () => {
      suite = await startImports('g8m');
      if (!suite.mode.ok) return;
      staff = await startStaff();
      await ensureDisc2(staff.s);
      rexId = await fixedPet(suite.s, 'Rex');
    });

    afterAll(async () => {
      await suite?.imports.cleanup();
      await suite?.records.cleanup();
      await suite?.docs.cleanup();
    });

    it(
      '[FR-211] One import U1 is read for review (the report needs an import with proposals)',
      whenFake(mode, async () => {
        spendImportCreate(owner(), 'U1 report target');
        const done = await runImport(
          suite,
          {
            target: { kind: 'pet', petId: rexId },
            files: [fixture('passport-legacy-rabies.png')],
          },
          'us-072 import',
        );
        expect(done.view.status).toBe('ready_for_review');
        importId = done.importId;
        const review = await mustReview(suite.s, importId);
        const first = review.proposals[0];
        if (first === undefined) throw new Error('The import has no proposal to report on.');
        proposalId = first.proposalId;
        const name = Object.keys(first.fields)[0];
        if (name === undefined) throw new Error('The proposal has no field.');
        field = name;
      }),
    );

    describe('[FR-211] user side: feedback and report', () => {
      it(
        'Feedback is created (201, status open), replayed with the same key (200, same id), and 2,500 characters are refused (400 too_big, maximum 2,000)',
        whenFake(mode, async () => {
          const key = feedbackKey(suite.s, 'idea');
          const body = {
            category: 'idea',
            text: 'T038 acceptance: export the calendar',
            context: { screen: '/app/calendar' },
          };
          const created = await createFeedback(suite.s, body, key);
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          const c = FeedbackCreatedSchema.parse(created.body);
          expect(c).toMatchObject({ category: 'idea', status: 'open' });
          expect(c.pagePermissionUntil).toBeUndefined();
          ideaId = c.feedbackId;
          const replay = await createFeedback(suite.s, body, key);
          expect(replay.status).toBe(200);
          expect(replay.body.feedbackId).toBe(ideaId);

          const long = await createFeedback(suite.s, {
            category: 'other',
            text: 'x'.repeat(2_500),
          });
          expect(long.status, JSON.stringify(long.body)).toBe(400);
          expect(issueCodes(long.body)).toContain('too_big');
          expect(JSON.stringify(long.body.details?.issues)).toContain('2000');

          const rule = await createFeedback(suite.s, {
            category: 'rule_error',
            text: 'T038 acceptance: a rule gives the wrong date',
          });
          expect(rule.status).toBe(201);
          ruleId = rule.body.feedbackId;
        }),
      );

      it(
        'Report a problem with the page permission (30 days) and without it; a third report for the admin-only step',
        whenFake(mode, async () => {
          const allowed = await createFeedback(
            suite.s,
            report(true, 'T038 acceptance: wrong value, page allowed'),
          );
          expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
          reportAllowedId = allowed.body.feedbackId;
          const until = Date.parse(allowed.body.pagePermissionUntil ?? '');
          const created = Date.parse(allowed.body.createdAt);
          expect(Number.isNaN(until)).toBe(false);
          expect(Math.abs(until - created - 30 * 86_400_000)).toBeLessThan(86_400_000);

          const denied = await createFeedback(
            suite.s,
            report(false, 'T038 acceptance: wrong value, page not allowed'),
          );
          expect(denied.status).toBe(201);
          expect(denied.body.pagePermissionUntil).toBeUndefined();
          reportDeniedId = denied.body.feedbackId;

          const third = await createFeedback(
            suite.s,
            report(true, 'T038 acceptance: wrong value, for the admin-only step'),
          );
          expect(third.status).toBe(201);
          reportAdminId = third.body.feedbackId;
        }),
      );
    });

    describe('[FR-212] rules editor only', () => {
      it(
        'The inbox shows rule errors only, other categories and the page are 404, a rule error opens',
        whenFake(mode, async () => {
          if (!staff.hasRulesEditor) {
            console.warn('[T032] rules-editor group missing: rules-editor step skipped.');
            return;
          }
          await setStaffRoles(staff, ['rules-editor']);
          const list = await listFeedbackInbox(staff);
          expect(list.status).toBe(200);
          const page = FeedbackPageSchema.parse(list.body);
          expect(page.items.length).toBeGreaterThan(0);
          expect(page.items.every((i) => i.category === 'rule_error')).toBe(true);
          expect(page.items.some((i) => i.feedbackId === ruleId)).toBe(true);
          const other = await listFeedbackInbox(staff, 'status=open&category=idea');
          expect(other.status).toBe(200);
          expect(other.body.items).toEqual([]);

          expect((await getFeedbackDetail(staff, owner(), ideaId)).status).toBe(404);
          const rule = await getFeedbackDetail(staff, owner(), ruleId);
          expect(rule.status).toBe(200);
          expect(FeedbackDetailSchema.parse(rule.body).category).toBe('rule_error');
          expect((await getFeedbackPageUrl(staff, owner(), reportAllowedId)).status).toBe(404);
        }),
      );
    });

    describe('[FR-212] support', () => {
      it(
        'Detail without a page (no permission), page URL with permission, page refused without it, audit entries',
        whenFake(mode, async () => {
          await setStaffRoles(staff, ['support']);
          const list = await listFeedbackInbox(staff);
          expect(list.status).toBe(200);
          const ids = FeedbackPageSchema.parse(list.body).items.map((i) => i.feedbackId);
          expect(ids).toEqual(expect.arrayContaining([ideaId, reportAllowedId, reportDeniedId]));

          const idea = FeedbackDetailSchema.parse(
            (await getFeedbackDetail(staff, owner(), ideaId)).body,
          );
          expect(idea.pagePermission.state).toBe('none');
          expect(idea.canViewPage).not.toBe(true);
          expect(idea.canResolve).toBe(true);

          const denied = await getFeedbackDetail(staff, owner(), reportDeniedId);
          expect(denied.status).toBe(200);
          expect(FeedbackDetailSchema.parse(denied.body).pagePermission.state).toBe('none');
          expect(denied.body.canViewPage).not.toBe(true);
          const noPage = await getFeedbackPageUrl(staff, owner(), reportDeniedId);
          expect(noPage.status).toBe(404);
          expect(noPage.body.details?.reason).toBe('no_page_permission');

          const allowed = await getFeedbackDetail(staff, owner(), reportAllowedId);
          expect(allowed.status).toBe(200);
          const detail = FeedbackDetailSchema.parse(allowed.body);
          expect(detail.pagePermission.state).toBe('active');
          expect(detail.canViewPage).toBe(true);
          expect(detail.importRef).toMatchObject({ importId, proposalId, field });
          const url = await getFeedbackPageUrl(staff, owner(), reportAllowedId);
          expect(url.status, JSON.stringify(url.body)).toBe(200);
          const parsed = FeedbackPageUrlSchema.parse(url.body);
          expect(Date.parse(parsed.expiresAt) - Date.now()).toBeLessThanOrEqual(90_000);
          expect(parsed.expiresAt).toBeDefined();
          const bytes = await fetchBytes(parsed.url);
          expect(bytes.status).toBe(200);
          expect(bytes.bytes.length).toBeGreaterThan(0);

          expect(await waitForAudit(staff.s.rt, staffSub(staff), 'feedback.viewed')).toBe(true);
          expect(await waitForAudit(staff.s.rt, staffSub(staff), 'feedback.page_viewed')).toBe(
            true,
          );
        }),
      );

      it(
        'Resolve: the item is resolved, expiresAt is set (12 months), the page permission ends, the audit entry exists, a replay is 200',
        whenFake(mode, async () => {
          const idea = await getFeedbackDetail(staff, owner(), ideaId);
          const resolved = await resolveFeedbackItem(staff, owner(), ideaId, idea.body.version);
          expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
          const r = FeedbackDetailSchema.parse(resolved.body);
          expect(r.status).toBe('resolved');
          expect(r.resolvedBy).toBe(staffSub(staff));
          expect(r.resolvedAt).toBeDefined();
          const stored = await readFeedbackItem(staff.s.rt, owner(), ideaId);
          expect(stored?.GSI2PK).toBe('FEEDBACK#resolved');
          const expiresAt = stored?.expiresAt;
          expect(typeof expiresAt).toBe('number');
          const days = ((expiresAt as number) * 1000 - Date.parse(r.resolvedAt ?? '')) / 86_400_000;
          expect(Math.abs(days - 365)).toBeLessThan(2);
          const replay = await resolveFeedbackItem(staff, owner(), ideaId, r.version);
          expect(replay.status).toBe(200);
          expect(replay.body.status).toBe('resolved');

          const report = await getFeedbackDetail(staff, owner(), reportAllowedId);
          const done = await resolveFeedbackItem(
            staff,
            owner(),
            reportAllowedId,
            report.body.version,
          );
          expect(done.status).toBe(200);
          const reportStored = await readFeedbackItem(staff.s.rt, owner(), reportAllowedId);
          expect(reportStored?.pagePermissionUntil).toBeUndefined();
          expect(typeof reportStored?.expiresAt).toBe('number');
          const ended = await getFeedbackPageUrl(staff, owner(), reportAllowedId);
          expect(ended.status).toBe(404);
          expect(ended.body.details?.reason).toBe('page_permission_ended');
          expect(await waitForAudit(staff.s.rt, staffSub(staff), 'feedback.resolved')).toBe(true);
        }),
      );
    });

    describe('[FR-212] admin only', () => {
      it(
        'Admin reads a report with a permission but has no page (404), and can resolve it',
        whenFake(mode, async () => {
          await setStaffRoles(staff, ['admin']);
          const detail = await getFeedbackDetail(staff, owner(), reportAdminId);
          expect(detail.status).toBe(200);
          const d = FeedbackDetailSchema.parse(detail.body);
          expect(d.canViewPage).not.toBe(true);
          expect((await getFeedbackPageUrl(staff, owner(), reportAdminId)).status).toBe(404);
          const done = await resolveFeedbackItem(staff, owner(), reportAdminId, d.version);
          expect(done.status).toBe(200);
          expect(done.body.status).toBe('resolved');
        }),
      );
    });
  },
);
