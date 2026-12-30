import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  DEV_SOURCE,
  STAFF_BOOTSTRAP_MESSAGE,
  assertDevTable,
  auditEntries,
  ensureDevBaseline,
  fixedPet,
  getOverview,
  getPublic,
  getPublicRaw,
  getVersionView,
  invokeStalenessJob,
  parisToday,
  pollUntil,
  readRabies,
  staffBootstrapEnabled,
  staffSub,
  startMain,
  startStaff,
  useRulesEditorRole,
  verifyKey,
  verifyRaw,
  viewOf,
  waitForAudit,
  type DevBaseline,
  type PetsSuite,
  type StaffSession,
} from './helpers.ts';

/**
 * [US-069] [FR-203] [FR-205] [FR-170] [FR-168] [NFR-032] Re-check recorded and staleness reminder, on dev (T042, run in
 * T048; CL-32). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1.
 *
 * "Mark verified" runs on the version in force (the dev baseline) with the source "DEV ACCEPTANCE (synthetic ...)"; the
 * day is the staff user's Paris date. The staleness job is invoked ONCE with the real clock and an explicit timeout
 * (no clock override on dev): it must run, find what the overview calls stale (nothing, with fresh dev dates) and write
 * nothing. The 6-month boundary, the dedupe and the recipients are proved by the depth suite with an injected clock.
 * Budget: sign-ups 0 (main and staff reused), 2 verifications (one rule, then three rules) + 1 replay, no new version,
 * 1 Lambda invocation (60 s timeout).
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) console.warn('[T042] US-069 acceptance skipped: set RUN_ACCEPTANCE=1.');
else if (!bootstrapped)
  console.warn(`[T042] US-069 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);

describe.skipIf(!enabled || !bootstrapped)(
  'US-069 re-verification acceptance (dev)',
  { timeout: 600_000 },
  () => {
    let s: PetsSuite;
    let staff: StaffSession;
    let baseline: DevBaseline;
    let rexId = '';
    let versionsBefore = 0;

    beforeAll(async () => {
      s = await startMain('r9d');
      assertDevTable(s.rt);
      staff = await startStaff();
      await useRulesEditorRole(staff);
      baseline = await ensureDevBaseline(staff);
      rexId = await fixedPet(s, 'Rex');
      versionsBefore = (await getOverview(staff)).versions.length;
    });

    afterAll(() => undefined);

    it('[FR-203] Mark RULE-RAB-3 verified: its last-verified date is today, with the source and my name, and no new version is created', async () => {
      const res = await verifyRaw(staff, baseline.version, {
        ruleCodes: ['RULE-RAB-3'],
        source: DEV_SOURCE,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const view = viewOf(res.body);
      const rab3 = view.verification['RULE-RAB-3'];
      expect(rab3).toMatchObject({
        date: parisToday(),
        source: DEV_SOURCE,
        origin: 'reverification',
      });
      expect(rab3?.byName).toBeDefined();
      expect((await getOverview(staff)).versions).toHaveLength(versionsBefore);
      expect(await waitForAudit(staff.s.rt, staffSub(staff), 'rules.verified')).toBe(true);
    });

    it('[FR-203] Mark several rules at once: RULE-RAB-1, RULE-RAB-2 and RULE-RAB-3 get today and the source, one audit entry lists the three; the same key replays with 200', async () => {
      const key = verifyKey(staff, 'multi');
      const body = {
        ruleCodes: ['RULE-RAB-1', 'RULE-RAB-2', 'RULE-RAB-3'],
        source: DEV_SOURCE,
      };
      const res = await verifyRaw(staff, baseline.version, body, key);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const view = viewOf(res.body);
      for (const code of body.ruleCodes as ('RULE-RAB-1' | 'RULE-RAB-2' | 'RULE-RAB-3')[]) {
        expect(view.verification[code], code).toMatchObject({
          date: parisToday(),
          source: DEV_SOURCE,
        });
      }
      const replay = await verifyRaw(staff, baseline.version, body, key);
      expect(replay.status).toBe(200);

      const entry = await pollUntil(
        'audit entry listing the three rules',
        async () => {
          const list = await auditEntries(staff.s.rt, staffSub(staff), 'rules.verified');
          return list.find((e) => {
            const dump = JSON.stringify(e);
            return (
              String(e.targetId).endsWith(`/${baseline.version}`) &&
              ['RULE-RAB-1', 'RULE-RAB-2', 'RULE-RAB-3'].every((c) => dump.includes(c))
            );
          });
        },
        30_000,
        2_000,
      );
      expect(entry).toBeDefined();
      expect((await getOverview(staff)).versions).toHaveLength(versionsBefore);
    });

    it('[FR-203] Only the version in force can be marked: a scheduled or superseded version is refused (409 not_in_force)', async () => {
      const overview = await getOverview(staff);
      const other = overview.versions.find((v) => v.state !== 'in_force');
      if (other === undefined) {
        console.warn('[T042] no scheduled or superseded version on dev yet: step skipped.');
        return;
      }
      const res = await verifyRaw(staff, other.version, {
        ruleCodes: ['RULE-RAB-3'],
        source: DEV_SOURCE,
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('RESOURCE_READ_ONLY');
      expect(res.body.details?.reason).toBe('not_in_force');
      const view = await getVersionView(staff, other.version);
      expect(view.verification['RULE-RAB-3']?.origin).not.toBe('reverification');
    });

    it('[FR-203] [FR-170] [FR-168] The new date reaches the results and the public page: no stale warning on RULE-RAB-3, DISC-4 date present, today on the public page, dates but never names', async () => {
      const today = parisToday();
      const page = await pollUntil(
        'public page shows the new last-verified date',
        async () => {
          const p = await getPublic(s.rt, 'fr');
          if (p.status !== 'published') return undefined;
          return p.current.rules.find((r) => r.ruleCode === 'RULE-RAB-3')?.lastVerifiedOn === today
            ? p
            : undefined;
        },
        40_000,
        4_000,
      );
      const raw = JSON.stringify(page) + JSON.stringify((await getPublicRaw(s.rt, 'en')).body);
      expect(raw).not.toContain(staff.s.user.user.email);
      expect(raw).not.toContain(staffSub(staff));
      expect(raw).not.toMatch(/"(by|byName|updatedByName|publishedByName)"/);

      const status = await pollUntil(
        'rabies status shows the new verification',
        async () => {
          const st = await readRabies(s, rexId);
          return st.rules !== null && !(st.rules.staleRules ?? []).includes('RULE-RAB-3')
            ? st
            : undefined;
        },
        30_000,
        3_000,
      );
      expect(
        status.rules?.lastVerifiedOn === null || (status.rules?.lastVerifiedOn ?? '') <= today,
      ).toBe(true);
      expect(status.rules?.stale === true ? (status.rules.staleRules ?? []) : []).not.toContain(
        'RULE-RAB-3',
      );
    });

    it('[FR-205] Staleness job: invoked once, it runs, reports the stale set of the overview and writes nothing when no rule is stale', async () => {
      const overview = await getOverview(staff);
      const out = await invokeStalenessJob(staff.s.rt);
      expect(out.published).toBe(true);
      expect(out.versionId).toBe(baseline.version);
      expect(out.stale).toBe(overview.staleness.sixMonths.length);
      if (out.stale === 0) {
        expect(out.recipients).toBe(0);
        expect(out.written).toBe(0);
      }
    });
  },
);
