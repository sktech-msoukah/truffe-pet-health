import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STAFF_BOOTSTRAP_MESSAGE,
  assertDevTable,
  cloneContent,
  createDraftRaw,
  deleteDraftRaw,
  discardOpenDraft,
  ensureDevBaseline,
  fixedPet,
  getOverview,
  getPublic,
  getPublicRaw,
  getVersionView,
  parisToday,
  putDraftRaw,
  readRabies,
  staffBootstrapEnabled,
  staffSub,
  startMain,
  startStaff,
  useRulesEditorRole,
  viewOf,
  type DevBaseline,
  type PetsSuite,
  type StaffSession,
} from './helpers.ts';

/**
 * [US-055] [FR-168] [FR-169] [FR-170] [NFR-022] [NFR-032] The public "Rules and sources" page and the version used by
 * date, on dev (T042, run in T048; CL-32). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1.
 *
 * "Version by date" runs on the dev baseline and, when it exists, on the later version published by the US-068 suite
 * (`effectiveFrom = 2099-12-31`): that version is NEVER read through `?date=` (the date is capped at today + 5 years);
 * here it is seen as `upcoming` on the public page while a status read for today still uses the version in force.
 * The literal 2027.1 / 2027-06-01 dates, the 13- and 11-month stale warning and the 320 px / keyboard page are engine,
 * depth and web tests. Budget: 0 sign-ups of its own (main + staff reused), rules writes: 1 draft created, saved and
 * discarded (no publication), the fixed pet "Rex" is only read.
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) console.warn('[T042] US-055 acceptance skipped: set RUN_ACCEPTANCE=1.');
else if (!bootstrapped)
  console.warn(`[T042] US-055 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);

describe.skipIf(!enabled || !bootstrapped)(
  'US-055 public rules acceptance (dev)',
  { timeout: 600_000 },
  () => {
    let s: PetsSuite;
    let staff: StaffSession;
    let baseline: DevBaseline;
    let rexId = '';
    let openedDraft: { version: string; rowVersion: number } | undefined;

    beforeAll(async () => {
      s = await startMain('r9b');
      assertDevTable(s.rt);
      staff = await startStaff();
      await useRulesEditorRole(staff);
      baseline = await ensureDevBaseline(staff);
      rexId = await fixedPet(s, 'Rex');
    });

    afterAll(async () => {
      // A draft left by a failed step is discarded so that the next suite starts clean.
      if (openedDraft !== undefined && staff !== undefined) {
        const view = await getVersionView(staff, openedDraft.version).catch(() => undefined);
        if (view !== undefined)
          await deleteDraftRaw(staff, openedDraft.version, view.rowVersion).catch(() => undefined);
      }
    });

    it('[FR-168] Public rules page: signed out, in French, every rule with its legal basis, effective date, last-verified date and official links', async () => {
      const raw = await getPublicRaw(s.rt, 'fr');
      expect(raw.status).toBe(200);
      const cache = raw.headers.get('cache-control') ?? '';
      expect(cache).toContain('public');
      expect(cache).toContain('max-age=300');
      const page = await getPublic(s.rt, 'fr');
      expect(page.status).toBe('published');
      if (page.status !== 'published') return;
      expect(page.lang).toBe('fr');
      expect(page.current.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(page.current.rules.length).toBeGreaterThanOrEqual(12);
      const today = parisToday();
      for (const rule of page.current.rules) {
        expect(rule.title, rule.ruleCode).not.toBe('');
        expect(rule.text, rule.ruleCode).not.toBe('');
        expect(rule.legalBasis.length, rule.ruleCode).toBeGreaterThan(0);
        // Stored last-verified dates of the dev baseline (synthetic) are asserted, never a legal verification.
        expect(rule.lastVerifiedOn, rule.ruleCode).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect((rule.lastVerifiedOn ?? '') <= today, rule.ruleCode).toBe(true);
      }
      expect(page.current.rules.some((r) => r.links.length > 0)).toBe(true);
      expect(page.current.coverage.destinations.length).toBeGreaterThan(0);
    });

    it('[FR-168] [NFR-022] The same page in English: every rule has its own English text; no editor name, e-mail or sub ever appears', async () => {
      const fr = await getPublic(s.rt, 'fr');
      const en = await getPublic(s.rt, 'en');
      expect(en.status).toBe('published');
      if (fr.status !== 'published' || en.status !== 'published') return;
      expect(en.lang).toBe('en');
      expect(en.current.rules.map((r) => r.ruleCode)).toEqual(
        fr.current.rules.map((r) => r.ruleCode),
      );
      const differing = en.current.rules.filter((r, i) => r.text !== fr.current.rules[i]?.text);
      expect(differing.length).toBe(en.current.rules.length);
      const dump = JSON.stringify([fr, en]);
      expect(dump).not.toContain(staff.s.user.user.email);
      expect(dump).not.toContain(staffSub(staff));
      expect(dump).not.toMatch(/"(by|byName|updatedByName|publishedByName)"/);
    });

    it('[FR-169] Version by date for a rabies status: a date before every version uses the current version, labelled as a fallback; today uses the version in force', async () => {
      const overview = await getOverview(staff);
      const earliest = [...overview.versions].map((v) => v.effectiveFrom).sort()[0];
      expect(earliest).toBeDefined();
      const before = new Date(`${earliest ?? baseline.effectiveFrom}T12:00:00Z`);
      before.setUTCDate(before.getUTCDate() - 1);
      const beforeDate = before.toISOString().slice(0, 10);
      const early = await readRabies(s, rexId, beforeDate);
      expect(early.rules?.selection).toBe('current_fallback');
      expect(early.rules?.version).toBe(overview.current);

      const today = await readRabies(s, rexId);
      expect(today.rules?.selection).toBe('effective');
      expect(today.rules?.version).toBe(overview.current);
      expect((today.rules?.effectiveFrom ?? '9999') <= parisToday()).toBe(true);
    });

    it('[FR-169] [FR-200] A later published version is `upcoming` on the public page and never the version of today (the 2099-12-31 version of the US-068 suite when it ran)', async () => {
      const overview = await getOverview(staff);
      const page = await getPublic(s.rt, 'fr');
      if (page.status !== 'published') throw new Error('The public page is not published.');
      expect(page.current.version).toBe(overview.current);
      const scheduled = overview.versions.filter((v) => v.state === 'scheduled');
      if (scheduled.length === 0) {
        expect(page.upcoming).toBeUndefined();
        return;
      }
      expect(page.upcoming).toBeDefined();
      expect((page.upcoming?.effectiveFrom ?? '') > page.current.effectiveFrom).toBe(true);
      expect(scheduled.map((v) => v.version)).toContain(page.upcoming?.version);
      const today = await readRabies(s, rexId);
      expect(today.rules?.version).toBe(page.current.version);
    });

    it('[FR-168] [FR-200] Drafts are never public: a draft with a changed waiting period is invisible on the public page', async () => {
      await discardOpenDraft(staff);
      const created = await createDraftRaw(staff);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const draft = viewOf(created.body);
      openedDraft = { version: draft.version, rowVersion: draft.rowVersion };
      const content = cloneContent(draft.content);
      const waiting = content.rules['RULE-RAB-3'].params.waitingDays;
      const changed = waiting === 30 ? 31 : 30;
      content.rules['RULE-RAB-3'].params.waitingDays = changed;
      const saved = await putDraftRaw(
        staff,
        draft.version,
        content,
        draft.rowVersion,
        'T048 acceptance: draft is not public',
      );
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const savedView = viewOf(saved.body);

      const page = await getPublic(s.rt, 'fr');
      if (page.status !== 'published') throw new Error('The public page is not published.');
      const rule = page.current.rules.find((r) => r.ruleCode === 'RULE-RAB-3');
      expect(rule?.params.map((p) => p.value)).not.toContain(changed);
      expect(page.current.version).not.toBe(draft.version);
      expect(page.upcoming?.version).not.toBe(draft.version);

      const discarded = await deleteDraftRaw(staff, draft.version, savedView.rowVersion);
      expect(discarded.status).toBe(204);
      openedDraft = undefined;
    });
  },
);
