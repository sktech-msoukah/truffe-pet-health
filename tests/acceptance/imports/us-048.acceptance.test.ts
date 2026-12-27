import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  CHIP_BRUNO,
  CHIP_LUNA,
  CHIP_MIMOSA,
  CHIP_OTHER,
  acceptProposal,
  assignGroupsToNewPet,
  api,
  chipOf,
  clearChip,
  confirmUntilDone,
  fixedPet,
  fixture,
  getImport,
  getPet,
  getRecord,
  listRecords,
  mustReview,
  oneProposal,
  patchImport,
  patchProposal,
  postConfirm,
  proposalsOf,
  rejectProposal,
  runImport,
  setChip,
  startImports,
  token,
  trackConfirmed,
  whenFake,
  type ImportsSuite,
} from './helpers.ts';

/**
 * [US-048] [FR-141] [FR-142] Duplicates and wrong-pet imports caught, on dev with the FAKE extractor (T036).
 * The fake fixture of the rabies page is fixed (vaccination of 2024-05-10, product "Vaxirab Demo", batch
 * "DEMO-RB-0001", valid until 2027-05-09), so the existing record the suite creates on Rex is that vaccination
 * (the spec example 2026-03-01 / "A123" cannot be returned by the committed fixture). Rex gets the stored chip
 * 250269800000555 for the mismatch steps and loses it at the end; "Max" (chip ...901) is found or created and never
 * deleted; "Luna" (cat, chip ...001) is created only when absent and never deleted (the 005 rule: no pet deleted).
 * Records created here are deleted at the end.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-048 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-048 acceptance (dev, fake extractor)', { timeout: 900_000 }, () => {
  let suite: ImportsSuite;
  let rexId = '';
  let maxId = '';
  const mode = () => suite?.mode;
  const target = () => ({ kind: 'pet', petId: rexId }) as const;

  beforeAll(async () => {
    suite = await startImports('r7e');
    if (!suite.mode.ok) return;
    rexId = await fixedPet(suite.s, 'Rex');
    maxId = await fixedPet(suite.s, 'Max');
    await clearChip(suite.s, rexId); // a previous interrupted run may have left a chip on Rex
    await setChip(suite.s, maxId, CHIP_BRUNO);
  });
  afterAll(async () => {
    await suite?.records.cleanup();
    await suite?.imports.cleanup();
    if (suite?.mode.ok) await clearChip(suite.s, rexId);
  });

  it(
    '[US-048] [FR-142] Unknown chip: the passport chip matches none of my pets and Rex has no chip, so no warning is shown',
    whenFake(mode, async () => {
      const { s } = suite;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('passport-legacy-identification.png')] },
        'unknown chip',
      );
      const review = await mustReview(s, done.importId);
      const group = review.import.groups?.find((g) => g.groupId !== 'unassigned');
      expect(group?.mismatch).toBeUndefined();
      expect(group?.matchedPetId).toBeUndefined();
      expect(review.proposals.some((p) => p.recordType === 'identification')).toBe(true);
    }),
  );

  let existingId = '';

  it(
    '[US-048] [FR-141] Duplicate flagged: the same rabies vaccination is "possible duplicate" with "skip" preselected, and "merge" fills only the empty fields of the existing record',
    whenFake(mode, async () => {
      const { s } = suite;
      // Existing record without "valid until" (an empty field the import can fill).
      const existing = await suite.records.createOk(rexId, {
        category: 'vaccination',
        date: '2024-05-10',
        valences: ['rabies'],
        product: 'Vaxirab Demo',
        batch: 'DEMO-RB-0001',
      });
      existingId = existing.recordId;
      const timeline = (await listRecords(s, rexId, { limit: 100 })).body.items.length;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('passport-legacy-rabies.png')] },
        'duplicate merge',
      );
      const rabies = oneProposal(await mustReview(s, done.importId), 'rabies_vaccination');
      expect(rabies.duplicateOf?.recordId).toBe(existingId);
      expect(rabies.duplicateAction).toBe('skip');
      const merge = await patchProposal(s, done.importId, rabies, { duplicateAction: 'merge' });
      expect(merge.status, JSON.stringify(merge.body)).toBe(200);
      const accepted = await acceptProposal(s, done.importId, merge.body);
      expect(accepted.ok, JSON.stringify(accepted.error)).toBe(true);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.mergedRecords).toBe(1);
      expect(res.body.createdRecords ?? 0).toBe(0);
      const rec = await getRecord(s, rexId, existingId);
      expect(rec.body.validUntil).toBe('2027-05-09'); // the empty field was filled
      expect(rec.body.product).toBe('Vaxirab Demo');
      expect(rec.body.batch).toBe('DEMO-RB-0001');
      expect((await listRecords(s, rexId, { limit: 100 })).body.items.length).toBe(timeline);
    }),
  );

  it(
    '[US-048] [FR-141] Add anyway: choosing "add" on a possible duplicate creates a second record with the imported values',
    whenFake(mode, async () => {
      const { s } = suite;
      const timeline = (await listRecords(s, rexId, { limit: 100 })).body.items.length;
      const done = await runImport(
        suite,
        { target: target(), files: [fixture('passport-legacy-rabies.png')] },
        'duplicate add',
      );
      const rabies = oneProposal(await mustReview(s, done.importId), 'rabies_vaccination');
      expect(rabies.duplicateOf?.recordId).toBe(existingId);
      const add = await patchProposal(s, done.importId, rabies, { duplicateAction: 'add' });
      expect(add.status).toBe(200);
      const accepted = await acceptProposal(s, done.importId, add.body);
      expect(accepted.ok, JSON.stringify(accepted.error)).toBe(true);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.createdRecords).toBe(1);
      const { recordIds } = await trackConfirmed(suite, done.importId, () => rexId);
      expect(recordIds).toHaveLength(1);
      expect(recordIds[0]).not.toBe(existingId);
      expect((await listRecords(s, rexId, { limit: 100 })).body.items.length).toBe(timeline + 1);
    }),
  );

  it(
    '[US-048] [FR-142] Chip mismatch and confirmed correction: the passport chip ...901 is Max\'s ("Assign to Max"), confirm is blocked until both groups are resolved, and the correction replaces Rex\'s number',
    whenFake(mode, async () => {
      const { s } = suite;
      await setChip(s, rexId, CHIP_OTHER);
      const done = await runImport(
        suite,
        {
          target: target(),
          files: [
            fixture('passport-2-identification.png'),
            fixture('passport-legacy-identification.png'),
          ],
        },
        'chip mismatch',
      );
      const review = await mustReview(s, done.importId);
      const groups = (review.import.groups ?? []).filter((g) => g.groupId !== 'unassigned');
      const bruno = groups.find((g) => g.labelParams?.chipSuffix === CHIP_BRUNO.slice(-3));
      const mimosa = groups.find((g) => g.labelParams?.chipSuffix === CHIP_MIMOSA.slice(-3));
      expect(bruno?.mismatch).toMatchObject({
        targetNumberSuffix: CHIP_OTHER.slice(-3),
        documentNumberSuffix: '901',
        otherPetId: maxId,
      });
      expect(mimosa?.mismatch).toMatchObject({ documentNumberSuffix: '678' });
      expect(mimosa?.mismatch?.otherPetId).toBeUndefined();

      // Blocking: decide the proposals first, then the confirmation must still refuse.
      const brunoIdent = oneProposal(review, 'identification', bruno!.groupId);
      const mimosaIdent = oneProposal(review, 'identification', mimosa!.groupId);
      expect((await rejectProposal(s, done.importId, brunoIdent)).ok).toBe(true);
      const accepted = await acceptProposal(s, done.importId, mimosaIdent);
      expect(accepted.ok, JSON.stringify(accepted.error)).toBe(true);
      const blocked = await postConfirm(s, done.importId, { disc3: true });
      expect(blocked.status, JSON.stringify(blocked.body)).toBe(409);
      expect(blocked.body.details?.reason).toBe('review_incomplete');
      // Only groups with an accepted proposal block (CL-14/15): Bruno's identification was rejected.
      expect(blocked.body.details?.unresolvedMismatches).toEqual([mimosa!.groupId]);

      const latest = await getImport(s, done.importId);
      const resolved = await patchImport(s, done.importId, latest.body.version, {
        groups: [
          { groupId: bruno!.groupId, resolution: 'assign_other' },
          { groupId: mimosa!.groupId, resolution: 'confirm_correction' },
        ],
      });
      expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
      const brunoView = resolved.body.groups?.find((g) => g.groupId === bruno!.groupId);
      expect(brunoView?.mismatch?.resolution).toBe('assign_other');
      expect(brunoView?.assignment).toEqual({ kind: 'pet', petId: maxId });

      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await chipOf(s, rexId)).toBe(CHIP_MIMOSA); // the confirmed correction
      const max = await getPet(s, maxId);
      expect(max.body.pet.name).toBe('Max'); // the rejected proposal changed nothing on Max
      expect(await chipOf(s, maxId)).toBe(CHIP_BRUNO);
    }),
  );

  it(
    '[US-048] [FR-142] New pet from passport: no pet exists before confirmation, then Luna (cat, chip ...001) is created from the confirmed values only',
    whenFake(mode, async () => {
      const { s } = suite;
      const list = await api<{ items: { petId: string; name: string }[] }>(
        s.rt,
        'GET',
        '/v1/pets',
        { token: token(s) },
      );
      const existingLuna = list.body.items.find((p) => p.name === 'Luna');
      const lunaChip = existingLuna === undefined ? undefined : await chipOf(s, existingLuna.petId);
      const done = await runImport(
        suite,
        { target: { kind: 'new_pet' }, files: [fixture('passport-legacy-identification.png')] },
        'new pet',
      );
      const review = await mustReview(s, done.importId);
      const ident = oneProposal(review, 'identification');
      const afterRun = await api<{ items: { name: string }[] }>(s.rt, 'GET', '/v1/pets', {
        token: token(s),
      });
      expect(afterRun.body.items.length).toBe(list.body.items.length); // nothing created before confirmation
      if (existingLuna !== undefined && lunaChip !== undefined) {
        console.info(
          '[T036] US-048: "Luna" already exists with a chip; the creation step is not repeated (pets are never deleted).',
        );
        return;
      }
      await assignGroupsToNewPet(s, done.importId); // a new-pet import needs its group assigned before confirm
      const accepted = await acceptProposal(s, done.importId, ident, {
        edits: { name: 'Luna', species: 'cat', identificationNumber: CHIP_LUNA },
      });
      expect(accepted.ok, JSON.stringify(accepted.error)).toBe(true);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.createdPetIds).toHaveLength(1);
      const created = await getPet(s, res.body.createdPetIds?.[0] ?? '');
      expect(created.body.pet).toMatchObject({ name: 'Luna', species: 'cat', status: 'active' });
      expect(created.body.identification).toMatchObject({ number: CHIP_LUNA });
      expect(
        proposalsOf(await mustReview(s, done.importId), 'identification')[0]?.result?.createdPetId,
      ).toBe(res.body.createdPetIds?.[0]);
    }),
  );
});
