import { AiConfigViewSchema, type AiConfigView } from '@truffe-pet-health/shared/api/ai-config';
import { ImportAllowanceSchema } from '@truffe-pet-health/shared/api/imports';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  AiConfigSession,
  QuotaSeed,
  STAFF_BOOTSTRAP_MESSAGE,
  confirmUntilDone,
  createImport,
  daysAgo,
  decideAll,
  ensureDisc2,
  fixedPet,
  fixture,
  getAiConfig,
  getImport,
  getRecord,
  isTerminal,
  issueCodes,
  issuePaths,
  mustReview,
  pollImport,
  readAllowance,
  readDisc2,
  readImportMeta,
  readSpentMicroUsd,
  setStaffRoles,
  spendImportCreate,
  staffBootstrapEnabled,
  staffSub,
  startImport,
  startImports,
  startStaff,
  sub,
  trackConfirmed,
  waitForAudit,
  whenFake,
  type CreateInput,
  type ImportsSuite,
  type StaffSession,
} from './helpers.ts';

/**
 * [US-067] [US-050] [FR-148] [FR-149] [FR-150] [FR-196] [FR-197] [FR-198] [FR-199] [NFR-032] AI governance and import
 * allowance on dev with the FAKE extractor (T032, run in T038; CL-30). Opt-in: RUN_ACCEPTANCE=1 and
 * ACCEPTANCE_STAFF_BOOTSTRAP=1 (the 002 back office precondition OQ-7).
 *
 * Serial by construction (one file, one run of the vitest acceptance config with fileParallelism false). Every test that
 * changes the runtime configuration or the quota counter is undone in afterAll, serially and with retry.
 * Budget: 0 or 1 sign-up for the main user (shared state), 1 staff sign-up (also the "second existing user" of the pause
 * steps; reused by us-072), POST /v1/imports of the main user: 5 here (I1, I2, I3 accepted; 1 paused and 1 quota
 * refusal), 1 more in us-072 = 6. PUT ai-config: <= 14. Nothing here opens a Bedrock window.
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) {
  console.warn('[T032] AI governance acceptance skipped: set RUN_ACCEPTANCE=1.');
} else if (!bootstrapped) {
  console.warn(`[T032] AI governance acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);
}

const SETTINGS_3000 = { maxOutputTokens: 3000, temperature: 0, timeoutSeconds: 60 };
const FILE = { mime: 'image/png', sizeBytes: 1000 };

describe.skipIf(!enabled || !bootstrapped)(
  'US-067 / US-050 AI governance acceptance (dev, fake extractor)',
  { timeout: 600_000 },
  () => {
    let suite: ImportsSuite;
    let staff: StaffSession;
    let cfg: AiConfigSession;
    let seed: QuotaSeed;
    let base: AiConfigView;
    let rexId = '';
    let capUsd = 0.15;
    const mode = () => suite?.mode;
    const target = () => ({ kind: 'pet', petId: rexId }) as const;
    const input = () => ({ target: target(), files: [fixture('passport-legacy-rabies.png')] });
    const refusalBody: CreateInput = { target: { kind: 'new_pet' }, files: [FILE] };

    // Shared by the ordered steps below.
    let i1 = '';
    let i2 = '';
    let meta1: Record<string, unknown> = {};
    let switched: AiConfigView | undefined;
    let disc2Before: { seq?: number } | undefined;

    beforeAll(async () => {
      suite = await startImports('g8m');
      if (!suite.mode.ok) return;
      staff = await startStaff();
      await setStaffRoles(staff, ['admin', 'support']);
      await ensureDisc2(staff.s);
      rexId = await fixedPet(suite.s, 'Rex');
      seed = new QuotaSeed(suite.s);
      cfg = new AiConfigSession(staff);
      base = await cfg.snapshot();
      const spent = await readSpentMicroUsd(suite.s.rt);
      const max = base.bounds.spendCapMaxUsd;
      capUsd = spent < 150_000 ? 0.15 : max;
      if (spent >= Math.round(max * 1_000_000))
        throw new Error(
          `The dev spend of the month (${spent} micro-USD) already reaches the maximum cap (${max} USD): run again next month.`,
        );
    });

    afterAll(async () => {
      const failures: string[] = [];
      const run = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
        try {
          await fn();
        } catch (e) {
          failures.push(`${what}: ${(e as Error).message}`);
          console.error(`[T032] cleanup "${what}" failed: ${(e as Error).message}`);
        }
      };
      await run('imports', () => suite?.imports.cleanup() ?? Promise.resolve());
      await run('records', () => suite?.records.cleanup() ?? Promise.resolve());
      await run('documents', () => suite?.docs.cleanup() ?? Promise.resolve());
      await run('quota counter', () => seed?.restore() ?? Promise.resolve());
      await run('AI configuration', () => cfg?.restore() ?? Promise.resolve());
      if (failures.length > 0)
        throw new Error(`Restore failed, fix by hand before the next run: ${failures.join(' | ')}`);
    });

    describe('[US-067] [FR-196] [FR-197] [FR-198] [FR-199] switch the model, the pins, the refusals', () => {
      it(
        '[FR-196] The configuration view is valid, names the processor (EU) and import I1 pins the current model, settings and limits at submit',
        whenFake(mode, async () => {
          const res = await getAiConfig(staff);
          expect(res.status).toBe(200);
          const view = AiConfigViewSchema.parse(res.body);
          expect(view.processor.region).toBe('eu');
          expect(view.models.some((m) => m.approval !== null)).toBe(true);
          expect(view.models.some((m) => m.approval === null)).toBe(true);
          expect(res.headers.get('etag')).toBe(`"v${view.version}"`);

          disc2Before = await readDisc2(suite.s);
          expect(disc2Before?.seq).toBeDefined();
          spendImportCreate(sub(suite.s), 'I1 baseline pins');
          const started = await startImport(suite, input());
          i1 = started.importId;
          meta1 = await readImportMeta(suite.s.rt, i1);
          expect(meta1.modelId).toBe(base.effectiveModelId);
          expect(meta1.limits).toEqual(base.fileLimits);
          const current = base.models.find((m) => m.modelId === base.effectiveModelId);
          expect(meta1.modelSettings).toEqual(current?.settings);
        }),
      );

      it(
        '[FR-197] A model without approval record is refused (nothing written); a spend cap or a file limit out of bounds is refused with its bounds',
        whenFake(mode, async () => {
          const before = await getAiConfig(staff);
          const unapproved = base.models.find((m) => m.approval === null);
          if (unapproved === undefined) throw new Error('The dev deploy has no unapproved model.');
          const refused = await cfg.apply(
            { activeModelId: unapproved.modelId },
            'T038 acceptance: unapproved model',
          );
          expect(refused.status, JSON.stringify(refused.body)).toBe(400);
          expect(issueCodes(refused.body)).toContain('model_not_approved');

          const tooMany = await cfg.apply(
            { fileLimits: { maxFiles: 50, maxPages: base.fileLimits.maxPages } },
            'T038 acceptance: maxFiles 50',
          );
          expect(tooMany.status).toBe(400);
          expect(issueCodes(tooMany.body)).toContain('out_of_bounds');
          expect(issuePaths(tooMany.body).join(' ')).toContain('maxFiles');

          const over = Math.round((base.bounds.spendCapMaxUsd + 0.01) * 100) / 100;
          const tooHigh = await cfg.apply({ spendCapUsd: over }, 'T038 acceptance: cap above max');
          expect(tooHigh.status).toBe(400);
          expect(issueCodes(tooHigh.body)).toContain('out_of_bounds');

          const after = await getAiConfig(staff);
          expect(after.body.version).toBe(before.body.version);
        }),
      );

      it(
        '[FR-196] [FR-197] [FR-198] Switch with quota 30, cap and settings: saved with history, audit entry and the same document is "no changes"',
        whenFake(mode, async () => {
          const next = base.models.find(
            (m) => m.approval !== null && m.modelId !== base.effectiveModelId,
          );
          if (next === undefined) throw new Error('No second approved model to switch to.');
          const reason = 'T038 acceptance: switch model, quota 30, cap and settings';
          const patch = {
            activeModelId: next.modelId,
            modelSettings: { [next.modelId]: SETTINGS_3000 },
            monthlyImportQuota: 30,
            spendCapUsd: capUsd,
            fileLimits: { maxFiles: 10, maxPages: 30 },
          };
          const res = await cfg.apply(patch, reason);
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          switched = AiConfigViewSchema.parse(res.body);
          expect(res.headers.get('etag')).toBe(`"v${switched.version}"`);
          expect(switched.version).toBeGreaterThan(base.version);
          expect(switched.activeModelId).toBe(next.modelId);
          expect(switched.effectiveModelId).toBe(next.modelId);
          expect(switched.monthlyImportQuota).toBe(30);
          expect(switched.spendCapUsd).toBe(capUsd);
          expect(switched.processor).toEqual(base.processor); // FR-199: not editable, unchanged
          const last = switched.history[0];
          expect(last?.toVersion).toBe(switched.version);
          expect(last?.by).toBe(staffSub(staff));
          expect(last?.reason).toBe(reason);
          expect(last?.changed).toEqual(
            expect.arrayContaining(['activeModelId', 'monthlyImportQuota', 'spendCapUsd']),
          );
          expect(await waitForAudit(staff.s.rt, staffSub(staff), 'ai_config.updated')).toBe(true);

          const again = await cfg.apply(patch, 'T038 acceptance: same document');
          expect(again.status).toBe(400);
          expect(issueCodes(again.body)).toContain('no_changes');
        }),
      );

      it(
        '[FR-196] [FR-199] The next import I2 pins the new model, settings and limits; I1 keeps its pins; no new acknowledgement is asked',
        whenFake(mode, async () => {
          if (switched === undefined) throw new Error('The switch step did not run.');
          spendImportCreate(sub(suite.s), 'I2 new pins, in progress during the pause');
          const started = await startImport(suite, input()); // throws on ACKNOWLEDGEMENT_REQUIRED (FR-199)
          i2 = started.importId;
          const meta2 = await readImportMeta(suite.s.rt, i2);
          expect(meta2.modelId).toBe(switched.activeModelId);
          expect(meta2.modelSettings).toEqual(SETTINGS_3000);
          expect(meta2.limits).toEqual({ maxFiles: 10, maxPages: 30 });
          expect(meta2.configVersion).toBe(`cfg-v${switched.version}`);
          const meta1After = await readImportMeta(suite.s.rt, i1);
          for (const k of ['modelId', 'modelSettings', 'limits', 'configVersion'])
            expect(meta1After[k], `I1 pin ${k}`).toEqual(meta1[k]);
          expect(meta1After.modelId).not.toBe(meta2.modelId);
          const disc2After = await readDisc2(suite.s);
          expect(disc2After?.seq).toBe(disc2Before?.seq);
        }),
      );
    });

    describe('[US-050] [FR-148] [FR-149] [FR-150] allowance, pause, quota, label', () => {
      it(
        '[FR-149] Cap 0 pauses AI for the main user and a second existing user: no resume date, 409 ai_spend_cap on create, the import in progress completes',
        whenFake(mode, async () => {
          const res = await cfg.apply({ spendCapUsd: 0 }, 'T038 acceptance: cap 0 (pause)');
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          for (const who of [suite.s, staff.s]) {
            const allowance = await readAllowance(who);
            expect(allowance.status).toBe(200);
            const a = ImportAllowanceSchema.parse(allowance.body);
            expect(a.aiPaused).toBe(true);
            expect(a.pause).toEqual({ reason: 'spend_cap' }); // no date when the cap is 0
          }
          spendImportCreate(sub(suite.s), 'refused while paused (main)');
          const main = await createImport(suite.s, refusalBody);
          expect(main.status, JSON.stringify(main.body)).toBe(409);
          expect(main.body.code).toBe('LIMIT_REACHED');
          expect(main.body.details).toMatchObject({ limit: 'ai_spend_cap' });
          expect(JSON.stringify(main.body.details)).not.toContain('resumesOn');
          const second = await createImport(staff.s, refusalBody); // other account: own throttle
          expect(second.status, JSON.stringify(second.body)).toBe(409);
          expect(second.body.details).toMatchObject({ limit: 'ai_spend_cap' });

          const done = await pollImport(
            suite.s,
            i2,
            isTerminal,
            'import started before the pause reaches a terminal status',
          );
          expect(done.status).toBe('ready_for_review');
        }),
      );

      it(
        '[FR-149] Cap raised: the pause ends and a create is accepted again (I3); confirmed, its record carries the "Imported with AI" origin data',
        whenFake(mode, async () => {
          const raised = await cfg.apply(
            { spendCapUsd: capUsd },
            'T038 acceptance: cap raised (resume)',
          );
          expect(raised.status).toBe(200);
          const allowance = ImportAllowanceSchema.parse((await readAllowance(suite.s)).body);
          expect(allowance.aiPaused).toBe(false);
          expect(allowance.pause).toBeNull();

          spendImportCreate(sub(suite.s), 'I3 after the cap is raised, confirmed');
          const started = await startImport(suite, input());
          await pollImport(suite.s, started.importId, isTerminal, 'I3 reaches a terminal status');
          const { s } = suite;
          const decided = await decideAll(s, started.importId);
          expect(decided.accepted.length).toBe(1);
          const confirmed = await confirmUntilDone(s, started.importId, {
            disc3: true,
            keepOriginals: false,
          });
          expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
          expect(confirmed.body.status).toBe('confirmed');
          const { recordIds } = await trackConfirmed(suite, started.importId, () => rexId);
          expect(recordIds).toHaveLength(1);
          const rec = await getRecord(s, rexId, recordIds[0] ?? '');
          expect(rec.status).toBe(200);
          expect(rec.body.origin.type).toBe('ai-import'); // the data behind the "Imported with AI" label (FR-150)
          expect(rec.body.origin.importId).toBe(started.importId);
          expect(rec.body.origin.confirmedAt).toBeDefined();
          const review = await mustReview(s, started.importId);
          expect(review.import.status).toBe('confirmed');
        }),
      );

      it(
        '[FR-148] Quota 20 with 18 then 20 seeded: allowance 2 left then exhausted; create answers 409 monthly_imports with the reset date; a manual record is still 201',
        whenFake(mode, async () => {
          const set = await cfg.apply(
            { monthlyImportQuota: 20 },
            'T038 acceptance: monthly quota 20',
          );
          expect(set.status).toBe(200);

          await seed.seed(18);
          const two = ImportAllowanceSchema.parse((await readAllowance(suite.s)).body);
          expect(two).toMatchObject({ monthlyQuota: 20, used: 18, remaining: 2, aiPaused: false });
          expect(two.resetsOn).toMatch(/^\d{4}-\d{2}-01$/);

          await seed.seed(20);
          const none = ImportAllowanceSchema.parse((await readAllowance(suite.s)).body);
          expect(none).toMatchObject({ monthlyQuota: 20, used: 20, remaining: 0 });

          spendImportCreate(sub(suite.s), 'refused, quota exhausted');
          const refused = await createImport(suite.s, refusalBody);
          expect(refused.status, JSON.stringify(refused.body)).toBe(409);
          expect(refused.body.code).toBe('LIMIT_REACHED');
          expect(refused.body.details).toMatchObject({
            limit: 'monthly_imports',
            max: 20,
            used: 20,
            resetsOn: none.resetsOn,
          });

          // CL-03: manual entry never reads the allowance.
          const manual = await suite.records.createOk(rexId, {
            category: 'visit',
            status: 'completed',
            date: daysAgo(3),
            visitType: 'check_up',
            reason: 'T038 quota exhausted, manual entry',
          });
          expect(manual.origin.type).toBe('manual');
          await seed.restore();
        }),
      );

      it(
        '[NFR-032] The allowance of the in-progress import and the stored counters are consistent after the restores (quota back, configuration back)',
        whenFake(mode, async () => {
          await seed.restore();
          await cfg.restore();
          const view = await getAiConfig(staff);
          expect(view.body.activeModelId).toBe(base.activeModelId);
          expect(view.body.monthlyImportQuota).toBe(base.monthlyImportQuota);
          expect(view.body.spendCapUsd).toBe(base.spendCapUsd);
          expect(view.body.fileLimits).toEqual(base.fileLimits);
          const allowance = ImportAllowanceSchema.parse((await readAllowance(suite.s)).body);
          expect(allowance.monthlyQuota).toBe(base.monthlyImportQuota);
          expect(allowance.remaining).toBeGreaterThan(0);
          const i1View = await getImport(suite.s, i1);
          expect(i1View.status).toBe(200);
        }),
      );
    });
  },
);
