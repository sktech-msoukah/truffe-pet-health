import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  acceptProposal,
  acceptRemaining,
  api,
  confirmUntilDone,
  discardImport,
  fixedPet,
  fixture,
  getImport,
  getRecord,
  importItems,
  itemsWith,
  listImports,
  listRecords,
  mustReview,
  oneProposal,
  patchProposal,
  pollUntil,
  postConfirm,
  proposalsOf,
  rejectProposal,
  runImport,
  currentKeysUnder,
  s3KeysUnder,
  bucketOf,
  secondSession,
  startImports,
  sub,
  token,
  trackConfirmed,
  whenFake,
  type ImportsSuite,
  type Processed,
} from './helpers.ts';

/**
 * [US-047] [FR-136] [FR-137] [FR-138] [FR-139] [FR-140] [FR-143] [FR-144] [FR-145] [FR-214] Check every value next to the
 * original, on dev with the FAKE extractor (T036). One import of three fixture pages on Rex: the legacy rabies page
 * (clean), the handwritten page ("03/04/25", low confidence) and the stamped page (a misread to reject). The visual
 * side-by-side and keyboard scenarios are e2e (tests/e2e/import-review.spec.ts), not here. The "Edits on two devices"
 * conflict is asserted at API level (stale `If-Match` answers 409 VERSION_CONFLICT with the current proposal).
 * Records created are deleted at the end; the confirmed import expires by TTL.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-047 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-047 acceptance (dev, fake extractor)', { timeout: 900_000 }, () => {
  let suite: ImportsSuite;
  let rexId = '';
  let main: Processed | undefined;
  let timelineBefore = 0;
  const mode = () => suite?.mode;
  const importId = (): string => {
    if (main === undefined) throw new Error('The review import did not run.');
    return main.importId;
  };

  beforeAll(async () => {
    suite = await startImports('r7d');
    if (!suite.mode.ok) return;
    rexId = await fixedPet(suite.s, 'Rex');
    const before = await listRecords(suite.s, rexId, { limit: 100 });
    timelineBefore = before.body.items.length;
    main = await runImport(
      suite,
      {
        target: { kind: 'pet', petId: rexId },
        files: [
          fixture('passport-legacy-rabies.png'),
          fixture('handwritten-date.png'),
          fixture('stamped-batch.png'),
        ],
      },
      'review import',
    );
  });
  afterAll(async () => {
    await suite?.records.cleanup();
    await suite?.imports.cleanup();
  });

  it(
    '[US-047] [FR-137] Nothing saved before confirmation: the import is "not saved", and Rex\'s timeline has none of the proposals',
    whenFake(mode, async () => {
      const { s } = suite;
      const view = await getImport(s, importId());
      expect(view.body.status).toBe('ready_for_review');
      const list = await listImports(s);
      expect(list.body.items.find((i) => i.importId === importId())?.notSaved).toBe(true);
      const timeline = await listRecords(s, rexId, { limit: 100 });
      expect(timeline.body.items.length).toBe(timelineBefore);
      const review = await mustReview(s, importId());
      expect(review.summary.undecided).toBe(3);
      expect(review.summary.canConfirm).toBe(false);
    }),
  );

  it(
    '[US-047] [FR-138] [FR-139] Low-confidence field must be acknowledged: Accept is refused, "accept all remaining" is refused, ticking the field allows it',
    whenFake(mode, async () => {
      const { s } = suite;
      const review = await mustReview(s, importId());
      const hand = proposalsOf(review, 'vaccination').find(
        (p) => p.fields.date?.confidence === 'low',
      )!;
      const refused = await patchProposal(s, importId(), hand, { decision: 'accepted' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
      expect(refused.body.details?.fields).toContain('date');
      const bulk = await acceptRemaining(s, importId(), review.import.version);
      expect(bulk.status).toBe(409);
      expect(bulk.body.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
      expect(bulk.body.details?.proposals).toContain(hand.proposalId);
      const ticked = await patchProposal(s, importId(), hand, { acknowledge: ['date'] });
      expect(ticked.status).toBe(200);
      expect(ticked.body.fields.date).toMatchObject({ acknowledged: true });
    }),
  );

  it(
    '[US-047] [FR-140] Validation: a "valid until" earlier than the vaccination date cannot be accepted until fixed',
    whenFake(mode, async () => {
      const { s } = suite;
      const review = await mustReview(s, importId());
      const rabies = oneProposal(review, 'rabies_vaccination');
      const edited = await patchProposal(s, importId(), rabies, {
        edits: { validUntil: '2024-01-01' },
      });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      const refused = await patchProposal(s, importId(), edited.body, { decision: 'accepted' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(400);
      expect(refused.body.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(refused.body.details?.issues)).toContain('validUntil');
      const fixed = await patchProposal(s, importId(), edited.body, {
        edits: { validUntil: '2027-05-09' },
      });
      expect(fixed.status).toBe(200);
    }),
  );

  it(
    '[US-047] [FR-144] [NFR-034] Resume on another device and edits on two devices: acknowledged fields are still there on a second session, a stale save answers VERSION_CONFLICT',
    whenFake(mode, async () => {
      const { s } = suite;
      const laptop = await secondSession(s);
      const review = await mustReview(laptop, importId());
      const hand = proposalsOf(review, 'vaccination').find(
        (p) => p.fields.date?.confidence === 'low',
      )!;
      expect(hand.fields.date?.acknowledged).toBe(true);
      // Phone and laptop edit the same proposal: the second save carries the version the phone already outdated.
      const phone = await mustReview(s, importId());
      const stale = proposalsOf(phone, 'vaccination').find(
        (p) => p.proposalId === hand.proposalId,
      )!;
      const first = await patchProposal(s, importId(), stale, { acknowledge: ['product'] });
      expect(first.status).toBe(200);
      const second = await patchProposal(laptop, importId(), stale, { acknowledge: ['product'] });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('VERSION_CONFLICT');
      expect(
        (second.body.details?.current as { proposalId?: string } | undefined)?.proposalId,
      ).toBe(hand.proposalId);
    }),
  );

  it(
    '[US-047] [FR-138] [FR-143] Edit and reject: the corrected vaccination is accepted ("edited by user") and the misread page is rejected',
    whenFake(mode, async () => {
      const { s } = suite;
      const review = await mustReview(s, importId());
      const hand = proposalsOf(review, 'vaccination').find(
        (p) => p.fields.date?.confidence === 'low',
      )!;
      const stamped = proposalsOf(review, 'vaccination').find(
        (p) => p.proposalId !== hand.proposalId,
      )!;
      const corrected = await acceptProposal(s, importId(), hand, {
        edits: { date: '2025-04-03', valences: 'DHPPi' },
      });
      expect(corrected.ok, JSON.stringify(corrected.error)).toBe(true);
      expect(corrected.proposal?.fields.date).toMatchObject({ edited: true, value: '2025-04-03' });
      const rejected = await rejectProposal(s, importId(), stamped);
      expect(rejected.ok).toBe(true);
      const rabies = oneProposal(await mustReview(s, importId()), 'rabies_vaccination');
      const accepted = await acceptProposal(s, importId(), rabies);
      expect(accepted.ok, JSON.stringify(accepted.error)).toBe(true);
    }),
  );

  it(
    '[US-047] [FR-138] [FR-143] Every proposal decided, and the DISC-3 disclaimer: without DISC-3 nothing is saved, with it the accepted records carry origin "AI import"',
    whenFake(mode, async () => {
      const { s } = suite;
      // Not ticking DISC-3 is refused before anything is written.
      const noDisc = await postConfirm(s, importId(), { disc3: false });
      expect(noDisc.status).toBe(400);
      expect(JSON.stringify(noDisc.body.details?.issues)).toContain('disc3_required');
      expect((await listRecords(s, rexId, { limit: 100 })).body.items.length).toBe(timelineBefore);
      const review = await mustReview(s, importId());
      expect(review.summary.undecided).toBe(0);
      expect(review.summary.canConfirm).toBe(true);
    }),
  );

  it(
    '[US-047] [FR-214] Double confirmation: two sessions confirm at the same time with different keys, each record is created exactly once',
    whenFake(mode, async () => {
      const { s } = suite;
      const laptop = await secondSession(s);
      const body = { disc3: true, keepOriginals: false };
      const [a, b] = await Promise.all([
        confirmUntilDone(s, importId(), body),
        confirmUntilDone(laptop, importId(), body),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect([a.body.status, b.body.status]).toEqual(['confirmed', 'confirmed']);
      const { recordIds } = await trackConfirmed(suite, importId(), () => rexId);
      expect(recordIds).toHaveLength(2);
      expect(new Set(recordIds).size).toBe(2);
      const timeline = await listRecords(s, rexId, { limit: 100 });
      expect(timeline.body.items.length).toBe(timelineBefore + 2);
      // Each record carries the AI-import origin, the confirming user, and the edited field.
      const edited = await Promise.all(recordIds.map((id) => getRecord(s, rexId, id)));
      for (const rec of edited) {
        const origin = rec.body.origin as Record<string, unknown>;
        expect(origin.type).toBe('ai-import');
        expect(origin.importId).toBe(importId());
        expect(origin.confirmedBy).toBe(sub(s));
        expect(origin.confirmedAt).toBeDefined();
      }
      const handwritten = edited.find((r) => r.body.date === '2025-04-03');
      expect(
        (handwritten?.body.origin as Record<string, unknown> | undefined)?.editedFields,
      ).toContain('date');
      // A third confirmation after the fact is idempotent: nothing is created.
      const again = await confirmUntilDone(s, importId(), body);
      expect(again.status).toBe(200);
      expect((await listRecords(s, rexId, { limit: 100 })).body.items.length).toBe(
        timelineBefore + 2,
      );
      const view = await getImport(s, importId());
      expect(view.body.status).toBe('confirmed');
    }),
  );

  it(
    '[US-047] [FR-145] Discard: the proposals and uploaded files are deleted and nothing was saved',
    whenFake(mode, async () => {
      const { s } = suite;
      const done = await runImport(
        suite,
        { target: { kind: 'pet', petId: rexId }, files: [fixture('passport-legacy-rabies.png')] },
        'discard',
      );
      const bucket = bucketOf(done.created.uploads[0]?.upload.url ?? '');
      const prefix = `imports/${sub(s)}/${done.importId}/`;
      expect((await s3KeysUnder(s.rt, bucket, prefix)).length).toBeGreaterThan(0);
      const before = (await listRecords(s, rexId, { limit: 100 })).body.items.length;
      const view = await getImport(s, done.importId);
      const gone = await discardImport(s, done.importId, view.body.version);
      expect(gone.status).toBe(204);
      expect((await getImport(s, done.importId)).status).toBe(404);
      await pollUntil(
        'children and files deleted',
        async () => {
          const items = await importItems(s.rt, done.importId);
          const children = items.filter((i) => i.SK !== 'META');
          const keys = await currentKeysUnder(s.rt, bucket, prefix);
          return children.length === 0 && keys.length === 0 ? true : undefined;
        },
        90_000,
        5_000,
      );
      expect(itemsWith(await importItems(s.rt, done.importId), 'PROP#')).toEqual([]);
      expect((await listRecords(s, rexId, { limit: 100 })).body.items.length).toBe(before);
      // A confirmed import cannot be discarded.
      const conflict = await api<{ details?: { reason?: string } }>(
        s.rt,
        'DELETE',
        `/v1/imports/${importId()}`,
        {
          token: token(s),
          headers: { 'if-match': `"v${(await getImport(s, importId())).body.version}"` },
        },
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.details?.reason).toBe('import_confirmed');
    }),
  );
});
