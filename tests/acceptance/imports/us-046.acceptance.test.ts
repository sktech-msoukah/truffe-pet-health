import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  bucketOf,
  confirmUntilDone,
  decideAll,
  fixedPet,
  fixture,
  getImport,
  importItems,
  itemsWith,
  localDateOf,
  mustReview,
  plus,
  pollUntil,
  readQuota,
  retryImport,
  runImport,
  currentKeysUnder,
  s3KeysUnder,
  s3Lifecycle,
  startImports,
  sub,
  trackConfirmed,
  trackLinkedDocs,
  whenFake,
  getRecord,
  pollImport,
  isTerminal,
  type ImportsSuite,
} from './helpers.ts';

/**
 * [US-046] [FR-133] [FR-134] [NFR-001] Failures handled, uploads not kept forever, on dev with the FAKE extractor (T036).
 * `always-unavailable.png` makes the fake extractor answer ServiceUnavailable on every attempt (4 attempts per page:
 * 1 + 3 retries). The 30-day expiry is NOT waited for: the suite reads `deletesOn`, the item `expiresAt` and the
 * `imports/` lifecycle rule (the deletion itself is unit-tested with an injected clock). The stuck-import scenario
 * (20 minutes without progress) is unit-tested with the injected clock and not run here.
 * Records, kept originals and imports created here are deleted or discarded at the end (confirmed imports expire by TTL).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-046 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-046 acceptance (dev, fake extractor)', { timeout: 600_000 }, () => {
  let suite: ImportsSuite;
  let rexId = '';
  const mode = () => suite?.mode;
  const target = () => ({ kind: 'pet', petId: rexId }) as const;

  beforeAll(async () => {
    suite = await startImports('r7c');
    if (suite.mode.ok) rexId = await fixedPet(suite.s, 'Rex');
  });
  afterAll(async () => {
    await suite?.records.cleanup();
    await suite?.docs.cleanup();
    await suite?.imports.cleanup();
  });

  it(
    '[US-046] [FR-133] Automatic retry then failure: the AI stays unavailable, 4 attempts per page, "failed" with Retry and Enter manually, quota unchanged',
    whenFake(mode, async () => {
      const { s } = suite;
      const before = await readQuota(s);
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('always-unavailable.png')] },
        'always unavailable',
      );
      expect(done.view.status).toBe('failed');
      expect(done.view.reason).toBe('all_files_failed');
      expect(done.view.files[0]).toMatchObject({ status: 'failed', reason: 'all_pages_failed' });
      expect(done.view.actions).toEqual(expect.arrayContaining(['retry', 'enter_manually']));
      const pages = itemsWith(await importItems(s.rt, done.importId), 'PAGE#');
      expect(pages).toHaveLength(1);
      expect(pages[0]).toMatchObject({
        outcome: 'failed',
        failReason: 'ai_unavailable',
        attempts: 4,
      });
      const after = await readQuota(s);
      expect(after.importsCounted).toBe(before.importsCounted);
      expect(after.importsCommitted).toBe(before.importsCommitted);

      // "Retry a failed import": queued again, fails again with the same fixture, still no quota used.
      const retried = await retryImport(s, done.importId);
      expect(retried.status, JSON.stringify(retried.body)).toBe(200);
      expect(['queued', 'processing']).toContain(retried.body.status);
      const again = await pollImport(s, done.importId, isTerminal, 'retried import ends');
      expect(again.status).toBe('failed');
      const final = await readQuota(s);
      expect(final.importsCounted).toBe(before.importsCounted);
    }),
  );

  it(
    '[US-046] [FR-126] [FR-133] Partial completion: 1 of 2 files keeps failing, the import is "partially completed", reviewable, and counts toward the quota',
    whenFake(mode, async () => {
      const { s } = suite;
      const before = await readQuota(s);
      const done = await runImport(
        suite,
        {
          target: target(),
          files: [fixture('always-unavailable.png'), fixture('passport-legacy-rabies.png')],
        },
        'partial completion',
      );
      expect(done.view.status).toBe('partially_completed');
      expect(done.view.files.map((f) => f.status)).toEqual(['failed', 'done']);
      expect(done.view.files[0]?.reason).toBe('all_pages_failed');
      const review = await mustReview(s, done.importId);
      expect(review.proposals.length).toBeGreaterThan(0);
      const after = await readQuota(s);
      expect(after.importsCounted).toBe(before.importsCounted + 1);
    }),
  );

  it(
    "[US-046] [FR-134] Originals kept: the files are in Rex's documents, linked to the created record, and the import shows no deletion date once confirmed",
    whenFake(mode, async () => {
      const { s } = suite;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('passport-legacy-rabies.png')] },
        'keep originals',
      );
      expect(done.view.keepOriginals).toBe(true); // the default
      const decided = await decideAll(s, done.importId);
      expect(decided.accepted.length).toBe(1);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: true });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.status).toBe('confirmed');
      const { recordIds } = await trackConfirmed(suite, done.importId, () => rexId);
      expect(recordIds).toHaveLength(1);
      const docs = await pollUntil(
        'kept original linked to the record',
        async () => {
          const ids = await trackLinkedDocs(suite, rexId, recordIds[0] ?? '');
          return ids.length > 0 ? ids : undefined;
        },
        90_000,
        5_000,
      );
      expect(docs.length).toBeGreaterThanOrEqual(1);
      const rec = await getRecord(s, rexId, recordIds[0] ?? '');
      expect(rec.body.origin.type).toBe('ai-import');
      expect(rec.body.origin.importId).toBe(done.importId);
      const view = await getImport(s, done.importId);
      expect(view.body.status).toBe('confirmed');
      expect(view.body.deletesOn).toBeUndefined();
    }),
  );

  it(
    '[US-046] [FR-134] Originals not kept: after the records are saved the import files are deleted and nothing is linked',
    whenFake(mode, async () => {
      const { s } = suite;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('stamped-batch.png')] },
        'do not keep originals',
      );
      const upload = done.created.uploads[0]?.upload.url ?? '';
      const bucket = bucketOf(upload);
      const prefix = `imports/${sub(s)}/${done.importId}/`;
      expect((await s3KeysUnder(s.rt, bucket, prefix)).length).toBeGreaterThan(0);
      await decideAll(s, done.importId);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { recordIds } = await trackConfirmed(suite, done.importId, () => rexId);
      expect(recordIds).toHaveLength(1);
      await pollUntil(
        'import objects deleted',
        async () =>
          (await currentKeysUnder(s.rt, bucket, prefix)).length === 0 ? true : undefined,
        90_000,
        5_000,
      );
      const rec = await getRecord(s, rexId, recordIds[0] ?? '');
      expect(rec.body.documents).toEqual([]);
    }),
  );

  it(
    '[US-046] [FR-134] Unconfirmed import expires: the list shows deletesOn = created day + 30, the item expires in 30 days and the imports/ lifecycle rule is 30 days',
    whenFake(mode, async () => {
      const { s } = suite;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('passport-legacy-identification.png')] },
        'expiry',
      );
      const created = localDateOf(done.created.import.createdAt);
      expect(done.view.deletesOn).toBe(plus(created, 30));
      const meta = (await importItems(s.rt, done.importId)).find((i) => i.SK === 'META');
      const expiresAt = Number(meta?.expiresAt);
      const createdMs = Date.parse(done.created.import.createdAt);
      expect(Math.abs(expiresAt * 1000 - (createdMs + 30 * 86_400_000))).toBeLessThan(
        2 * 86_400_000,
      );
      const bucket = bucketOf(done.created.uploads[0]?.upload.url ?? '');
      const rules = await s3Lifecycle(s.rt, bucket);
      const rule = rules.find(
        (r) =>
          r.Status === 'Enabled' &&
          (r.Filter?.Prefix ?? r.Prefix) === 'imports/' &&
          r.Expiration?.Days !== undefined,
      );
      expect(rule, JSON.stringify(rules)).toBeDefined();
      expect(rule?.Expiration?.Days).toBe(30);
    }),
  );
});
