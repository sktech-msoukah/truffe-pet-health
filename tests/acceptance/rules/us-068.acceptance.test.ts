import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  DEV_SOURCE,
  FUTURE_EFFECTIVE,
  STAFF_BOOTSTRAP_MESSAGE,
  assertDevTable,
  auditEntries,
  cloneContent,
  codesOf,
  createDraftRaw,
  deleteDraftRaw,
  discardOpenDraft,
  draftPath,
  ensureDevBaseline,
  expectRunMatchesLocal,
  fixedPet,
  getOverview,
  getPublic,
  getVersionView,
  localRun,
  parisToday,
  pathsOf,
  pollUntil,
  publishRaw,
  putDraftRaw,
  readRabies,
  runCasesRaw,
  runOf,
  setStaffRoles,
  spendFuturePublication,
  staffBootstrapEnabled,
  staffReq,
  staffSub,
  startMain,
  startStaff,
  useRulesEditorRole,
  viewOf,
  waitForAudit,
  withVerification,
  type DevBaseline,
  type PetsSuite,
  type RulesErr,
  type StaffSession,
} from './helpers.ts';

/**
 * [US-068] [FR-200] [FR-201] [FR-202] [FR-204] [FR-194] [NFR-014] [NFR-032] Publish a new rules version, on dev (T042,
 * run in T048; CL-32). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1 (OQ-7).
 *
 * The draft removes `MT` AND `IE` from the echinococcus territories: no bundled reference case mentions Malta, so
 * removing `MT` alone fails no case; removing `IE` makes the Ireland cases fail, which is what the scenario needs.
 * The counts are asserted against the same run computed locally by the engine. The publication has failures, hence a
 * justification, and `effectiveFrom = 2099-12-31` so that today's results never change. It is never read with
 * `?date=2099-12-31` (capped at today + 5 years): it is proved by the overview (`scheduled`), the public page
 * (`upcoming`) and a status read for today that still uses the version in force (the 10 s refresh is a depth test).
 * Roles are walked as editor, then support only, then admin only (each removal closes within 60 s).
 * Budget: sign-ups 0 (main and staff reused), dev publications of the run: 1 (`spendFuturePublication`), case runs: 3
 * (limit 30 per hour), draft writes about 14 (limit 60 per hour). The draft is published, so nothing is left to clean.
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) console.warn('[T042] US-068 acceptance skipped: set RUN_ACCEPTANCE=1.');
else if (!bootstrapped)
  console.warn(`[T042] US-068 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);

const JUSTIFICATION =
  'T048 acceptance: Ireland removed on purpose, effective 2099-12-31 (synthetic)';

describe.skipIf(!enabled || !bootstrapped)(
  'US-068 rules publication acceptance (dev)',
  { timeout: 1_200_000 },
  () => {
    let s: PetsSuite;
    let staff: StaffSession;
    let baseline: DevBaseline;
    let rexId = '';
    let draftId = '';
    let rowVersion = 0;
    let baseView: Awaited<ReturnType<typeof getVersionView>>;
    let published = false;

    beforeAll(async () => {
      s = await startMain('r9c');
      assertDevTable(s.rt);
      staff = await startStaff();
      await useRulesEditorRole(staff);
      baseline = await ensureDevBaseline(staff);
      baseView = await getVersionView(staff, baseline.version);
      rexId = await fixedPet(s, 'Rex');
      await discardOpenDraft(staff);
    });

    afterAll(async () => {
      // An interrupted run must not leave a draft that blocks the next one.
      if (staff !== undefined && !published) await discardOpenDraft(staff).catch(() => undefined);
    });

    describe('[FR-200] draft and edit', () => {
      it('Create the draft from the version in force: id <year>.<n>, not listed as published, and a second draft answers 409 with the existing one', async () => {
        const created = await createDraftRaw(staff);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const view = viewOf(created.body);
        draftId = view.version;
        rowVersion = view.rowVersion;
        expect(draftId).toMatch(new RegExp(`^${parisToday().slice(0, 4)}\\.[0-9]{1,4}$`));
        expect(view).toMatchObject({ status: 'draft', basedOn: baseline.version });

        const again = await createDraftRaw(staff);
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('RESOURCE_READ_ONLY');
        expect(again.body.details?.reason).toBe('draft_exists');
        expect(again.body.details?.version).toBe(draftId);

        const overview = await getOverview(staff);
        expect(overview.draft?.version).toBe(draftId);
        expect(overview.versions.map((v) => v.version)).not.toContain(draftId);
        expect(await waitForAudit(staff.s.rt, staffSub(staff), 'rules.draft_created')).toBe(true);
      });

      it('Out-of-bounds or unknown values are refused with the field in error and nothing is written (waiting period 400 days, territory "ZZ")', async () => {
        const view = await getVersionView(staff, draftId);
        const waiting = cloneContent(view.content);
        waiting.rules['RULE-RAB-3'].params.waitingDays = 400;
        const r1 = await putDraftRaw(staff, draftId, waiting, view.rowVersion);
        expect(r1.status).toBe(400);
        expect(codesOf(r1.body)).toContain('out_of_bounds');
        expect(pathsOf(r1.body).join(' ')).toContain('RULE-RAB-3');

        const zone = cloneContent(view.content);
        zone.rules['RULE-ECH-1'].params.territories = [
          ...zone.rules['RULE-ECH-1'].params.territories,
          'ZZ',
        ];
        const r2 = await putDraftRaw(staff, draftId, zone, view.rowVersion);
        expect(r2.status).toBe(400);
        expect(codesOf(r2.body)).toContain('unknown_country');

        const after = await getVersionView(staff, draftId);
        expect(after.rowVersion).toBe(view.rowVersion);
        expect(after.contentSha256).toBe(view.contentSha256);
      });

      it('Engine compatibility: a draft needing another engine major cannot be run ("this rules version needs a software update")', async () => {
        const view = await getVersionView(staff, draftId);
        const other = cloneContent(view.content);
        other.engineMajor = view.content.engineMajor + 1;
        const saved = await putDraftRaw(staff, draftId, other, view.rowVersion);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const run = await runCasesRaw(staff, draftId);
        expect(run.status).toBe(409);
        expect(run.body.details?.reason).toBe('engine_incompatible');
        const fresh = await getVersionView(staff, draftId);
        const back = cloneContent(fresh.content);
        back.engineMajor = baseView.content.engineMajor;
        const restored = await putDraftRaw(staff, draftId, back, fresh.rowVersion);
        expect(restored.status, JSON.stringify(restored.body)).toBe(200);
      });

      it('Edit the echinococcus territories (without MT and IE), the legal basis and the FR/EN texts: the draft is saved at the next version and is not visible to users', async () => {
        const view = await getVersionView(staff, draftId);
        const content = withVerification(view.content, parisToday(), DEV_SOURCE);
        const ech = content.rules['RULE-ECH-1'];
        ech.params.territories = ech.params.territories.filter((t) => t !== 'MT' && t !== 'IE');
        expect(ech.params.territories.length).toBeGreaterThan(0);
        ech.legalBasis = [
          ...ech.legalBasis,
          { citation: { fr: 'Acceptation DEV (synthétique)', en: 'DEV acceptance (synthetic)' } },
        ];
        ech.text = {
          fr: `${ech.text.fr} (brouillon d'acceptation)`,
          en: `${ech.text.en} (acceptance draft)`,
        };
        content.effectiveFrom = FUTURE_EFFECTIVE;
        const saved = await putDraftRaw(
          staff,
          draftId,
          content,
          view.rowVersion,
          'T048 acceptance',
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const next = viewOf(saved.body);
        expect(next.rowVersion).toBeGreaterThan(view.rowVersion);
        expect(next.content.rules['RULE-ECH-1'].params.territories).not.toContain('MT');
        rowVersion = next.rowVersion;

        const page = await getPublic(s.rt, 'fr');
        if (page.status !== 'published') throw new Error('The public page is not published.');
        expect(page.current.version).not.toBe(draftId);
        expect(page.upcoming?.version).not.toBe(draftId);
        expect(await waitForAudit(staff.s.rt, staffSub(staff), 'rules.draft_updated')).toBe(true);
      });

      it('Concurrent edits: a save with a stale version answers 409 with the current draft and overwrites nothing', async () => {
        const view = await getVersionView(staff, draftId);
        const stale = await putDraftRaw(staff, draftId, view.content, view.rowVersion - 1);
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('VERSION_CONFLICT');
        expect(stale.body.details?.current).toBeDefined();
        const after = await getVersionView(staff, draftId);
        expect(after.contentSha256).toBe(view.contentSha256);
        rowVersion = after.rowVersion;
      });
    });

    describe('[FR-201] reference cases and publication gates', () => {
      let runIdA = '';
      let runIdB = '';

      it('Publication needs a run of the cases on the saved content: an unknown run id is refused (run_required)', async () => {
        const res = await publishRaw(staff, draftId, rowVersion, {
          runId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
          justification: JUSTIFICATION,
        });
        expect(res.status).toBe(409);
        expect(res.body.details?.reason).toBe('run_required');
      });

      it('Unverified rule blocks publication: a rule without last-verified date and source is refused (not_verified) and the run counts equal the local engine run', async () => {
        const view = await getVersionView(staff, draftId);
        const content = cloneContent(view.content);
        delete content.rules['RULE-ECH-1'].lastVerified;
        const saved = await putDraftRaw(staff, draftId, content, view.rowVersion);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);

        const run = await runCasesRaw(staff, draftId);
        expect(run.status, JSON.stringify(run.body)).toBe(201);
        const result = runOf(run.body);
        runIdA = result.runId;
        const saved2 = await getVersionView(staff, draftId);
        const current = await getVersionView(staff, result.comparedWith ?? baseline.version);
        expectRunMatchesLocal(result, localRun(saved2.content, current.content));

        const pub = await publishRaw(staff, draftId, saved2.rowVersion, {
          runId: runIdA,
          justification: JUSTIFICATION,
        });
        expect(pub.status).toBe(400);
        expect(codesOf(pub.body)).toContain('not_verified');
        expect(pathsOf(pub.body).join(' ')).toContain('RULE-ECH-1');
        rowVersion = saved2.rowVersion;
      });

      it('Cases must run on the saved content: after a new save the earlier run is refused (run_required) until the cases run again', async () => {
        const view = await getVersionView(staff, draftId);
        const content = cloneContent(view.content);
        content.rules['RULE-ECH-1'].lastVerified = { date: parisToday(), source: DEV_SOURCE };
        const saved = await putDraftRaw(staff, draftId, content, view.rowVersion);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const fresh = await getVersionView(staff, draftId);
        const stale = await publishRaw(staff, draftId, fresh.rowVersion, {
          runId: runIdA,
          justification: JUSTIFICATION,
        });
        expect(stale.status).toBe(409);
        expect(stale.body.details?.reason).toBe('run_required');
        rowVersion = fresh.rowVersion;
      });

      it('Reference cases: the run counts (passed + failed = total, failed >= 1, differs >= 1) equal the local engine run and the failing cases are the echinococcus ones', async () => {
        const run = await runCasesRaw(staff, draftId);
        expect(run.status, JSON.stringify(run.body)).toBe(201);
        const result = runOf(run.body);
        runIdB = result.runId;
        const view = await getVersionView(staff, draftId);
        const current = await getVersionView(staff, result.comparedWith ?? baseline.version);
        expectRunMatchesLocal(result, localRun(view.content, current.content));
        expect(result.failed).toBeGreaterThanOrEqual(1);
        expect(result.differs).toBeGreaterThanOrEqual(1);
        const failing = result.results.filter((r) => r.status === 'failed');
        expect(failing.every((r) => r.caseId.includes('ech'))).toBe(true);
        expect(view.latestRun?.runId).toBe(runIdB);
        rowVersion = view.rowVersion;
        expect(await waitForAudit(staff.s.rt, staffSub(staff), 'rules.cases_run')).toBe(true);
      });

      it('A run or a publication on a draft that does not exist answers 409 draft_not_found', async () => {
        const missing = `${parisToday().slice(0, 4)}.9999`;
        const run = await runCasesRaw(staff, missing);
        expect(run.status).toBe(409);
        expect(run.body.details?.reason).toBe('draft_not_found');
        const pub = await publishRaw(staff, missing, 1, {
          runId: runIdB,
          justification: JUSTIFICATION,
        });
        expect(pub.status).toBe(409);
        expect(pub.body.details?.reason).toBe('draft_not_found');
      });

      it('Publish without a justification is refused (justification_required); with one, the version is published, scheduled for 2099-12-31, and the justification is audit-logged', async () => {
        const refused = await publishRaw(staff, draftId, rowVersion, { runId: runIdB });
        expect(refused.status).toBe(400);
        expect(codesOf(refused.body)).toContain('justification_required');
        expect((await getVersionView(staff, draftId)).status).toBe('draft');

        spendFuturePublication(s.runId, `publish ${draftId} effective ${FUTURE_EFFECTIVE}`);
        const ok = await publishRaw(staff, draftId, rowVersion, {
          runId: runIdB,
          justification: JUSTIFICATION,
        });
        expect(ok.status, JSON.stringify(ok.body)).toBe(200);
        published = true;
        const view = viewOf(ok.body);
        expect(view).toMatchObject({ status: 'published', withFailures: true });
        expect(view.content.effectiveFrom).toBe(FUTURE_EFFECTIVE);
        expect(view.justification).toBe(JUSTIFICATION);

        const entry = await pollUntil(
          'publication audit entry with the justification',
          async () => {
            const list = await auditEntries(staff.s.rt, staffSub(staff), 'rules.version_published');
            return list.find(
              (e) =>
                String(e.targetId).endsWith(`/${draftId}`) &&
                JSON.stringify(e).includes(JUSTIFICATION),
            );
          },
          30_000,
          2_000,
        );
        expect(entry).toBeDefined();
      });
    });

    describe('[FR-202] [FR-204] after the publication', () => {
      it('Version history: the overview lists the new version as scheduled and the baseline as in force, each readable read-only', async () => {
        const overview = await getOverview(staff);
        const mine = overview.versions.find((v) => v.version === draftId);
        expect(mine).toMatchObject({
          effectiveFrom: FUTURE_EFFECTIVE,
          state: 'scheduled',
          withFailures: true,
        });
        expect(mine?.publishedByName).toBeDefined();
        expect(overview.current).toBe(baseline.version);
        expect(overview.versions.find((v) => v.version === baseline.version)?.state).toBe(
          'in_force',
        );
        expect(overview.draft).toBeNull();
        const opened = await getVersionView(staff, draftId);
        expect(opened.status).toBe('published');
        expect(opened.state).toBe('scheduled');
      });

      it('The public page lists it as upcoming (the 2099-12-31 version) and today still uses the version in force; no status is read for 2099-12-31', async () => {
        const upcoming = await pollUntil(
          'public page upcoming version',
          async () => {
            const page = await getPublic(s.rt, 'fr');
            return page.status === 'published' && page.upcoming?.version === draftId
              ? page
              : undefined;
          },
          40_000,
          4_000,
        );
        if (upcoming.status !== 'published') throw new Error('unreachable');
        expect(upcoming.upcoming?.effectiveFrom).toBe(FUTURE_EFFECTIVE);
        expect(upcoming.current.version).toBe(baseline.version);
        const today = await readRabies(s, rexId);
        expect(today.rules?.version).toBe(baseline.version);
        expect(today.rules?.selection).toBe('effective');
      });

      it('Immutable: a PUT on the published baseline is refused (409, read only) and the version is unchanged', async () => {
        const before = await getVersionView(staff, baseline.version);
        const res = await staffReq<RulesErr>(staff, 'PUT', draftPath(baseline.version), {
          body: { content: before.content },
          headers: { 'if-match': '"v1"' },
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('RESOURCE_READ_ONLY');
        const after = await getVersionView(staff, baseline.version);
        expect(after.contentSha256).toBe(before.contentSha256);
      });

      it('Audit: draft created, updated, cases run and version published are logged with the staff user; discard is covered with the admin step', async () => {
        for (const action of [
          'rules.draft_created',
          'rules.draft_updated',
          'rules.cases_run',
          'rules.version_published',
        ]) {
          expect(await waitForAudit(staff.s.rt, staffSub(staff), action), action).toBe(true);
        }
      });
    });

    describe('[FR-200] roles: support may not, admin may', () => {
      it('Non-editor: with the support role only, the rules administration answers 404 and the public page stays open', async () => {
        await setStaffRoles(staff, ['support']);
        for (const [method, path] of [
          ['GET', '/v1/admin/rules'],
          ['GET', `/v1/admin/rules/versions/${baseline.version}`],
          ['POST', '/v1/admin/rules/drafts'],
        ] as const) {
          const res = await staffReq<RulesErr>(staff, method, path);
          expect(res.status, `${method} ${path}`).toBe(404);
        }
        expect((await getPublic(s.rt, 'en')).status).toBe('published');
      });

      it('Admin may open, draft and discard rules (the publication is not repeated: one per run)', async () => {
        await setStaffRoles(staff, ['admin']);
        const overview = await getOverview(staff);
        expect(overview.current).toBe(baseline.version);
        const created = await createDraftRaw(staff);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const view = viewOf(created.body);
        const discarded = await deleteDraftRaw(staff, view.version, view.rowVersion);
        expect(discarded.status).toBe(204);
        expect(await waitForAudit(staff.s.rt, staffSub(staff), 'rules.draft_discarded')).toBe(true);
        expect((await getOverview(staff)).draft).toBeNull();
      });
    });
  },
);
