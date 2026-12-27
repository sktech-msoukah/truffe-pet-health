import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  acceptProposal,
  api,
  confirmUntilDone,
  contactTracker,
  contactsPath,
  fixedPet,
  fixture,
  getRecord,
  mustReview,
  oneProposal,
  patchProposal,
  runImport,
  startImports,
  token,
  trackConfirmed,
  whenFake,
  type ContactBody,
  type ContactTracker,
  type ImportsSuite,
} from './helpers.ts';

/**
 * [US-058] [FR-176] Re-run (006, "Match from import", T036): the vet stamp read by the import is matched to my existing
 * contact, and an unknown clinic proposes a new contact that is created only when I confirm. The fake rabies page reads
 * the clinic "Demo Vet Clinic" and the vet "Dr. Demo Veterinarian" (the spec's "Clinique du Parc" cannot come from the
 * committed fixture). Contacts and records created here are deleted at the end. Fake extractor only.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-058 match acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)(
  'US-058 match from import (dev, fake extractor)',
  { timeout: 900_000 },
  () => {
    let suite: ImportsSuite;
    let contacts: ContactTracker;
    let rexId = '';
    const mode = () => suite?.mode;
    const target = () => ({ kind: 'pet', petId: rexId }) as const;
    const count = async (): Promise<number> =>
      (
        await api<{ items: ContactBody[] }>(suite.s.rt, 'GET', contactsPath(), {
          token: token(suite.s),
        })
      ).body.items.length;

    beforeAll(async () => {
      suite = await startImports('r7h');
      contacts = contactTracker(suite.s);
      if (suite.mode.ok) rexId = await fixedPet(suite.s, 'Rex');
    });
    afterAll(async () => {
      await suite?.records.cleanup();
      await suite?.imports.cleanup();
      await contacts?.cleanup();
    });

    it(
      '[US-058] [FR-176] Match from import: an unknown clinic proposes a new contact that is NOT created unless I confirm, and an existing contact is matched',
      whenFake(mode, async () => {
        const { s } = suite;
        // 1. Unknown clinic, the owner does not ask for a contact: nothing is created.
        const before = await count();
        const a = await runImport(
          suite,
          { target: target(), files: [fixture('passport-legacy-rabies.png')] },
          'unknown clinic',
        );
        const proposalA = oneProposal(await mustReview(s, a.importId), 'rabies_vaccination');
        expect(proposalA.vetMatch?.kind).toBe('none');
        expect(proposalA.vetMatch?.chosenContactId ?? null).toBeNull();
        const keep = await patchProposal(s, a.importId, proposalA, {
          vetContact: { createContact: false },
        });
        expect(keep.status, JSON.stringify(keep.body)).toBe(200);
        expect((await acceptProposal(s, a.importId, keep.body)).ok).toBe(true);
        const resA = await confirmUntilDone(s, a.importId, { disc3: true, keepOriginals: false });
        expect(resA.status, JSON.stringify(resA.body)).toBe(200);
        await trackConfirmed(suite, a.importId, () => rexId);
        expect(await count()).toBe(before);

        // 2. The clinic now exists in my contacts: the import matches it and creates nothing.
        const created = await contacts.create({
          clinicName: 'Demo Vet Clinic',
          vetName: 'Dr. Demo Veterinarian',
        });
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const afterCreate = await count();
        const b = await runImport(
          suite,
          { target: target(), files: [fixture('passport-legacy-rabies.png')] },
          'matched clinic',
        );
        const proposalB = oneProposal(await mustReview(s, b.importId), 'rabies_vaccination');
        expect(proposalB.vetMatch?.kind).toBe('match');
        expect(proposalB.vetMatch?.contactIds).toContain(created.body.contactId);
        const addB = await patchProposal(s, b.importId, proposalB, { duplicateAction: 'add' });
        expect((await acceptProposal(s, b.importId, addB.body)).ok).toBe(true);
        const resB = await confirmUntilDone(s, b.importId, { disc3: true, keepOriginals: false });
        expect(resB.status, JSON.stringify(resB.body)).toBe(200);
        const tracked = await trackConfirmed(suite, b.importId, () => rexId);
        expect(resB.body.createdContacts ?? 0).toBe(0);
        expect(await count()).toBe(afterCreate);
        const rec = await getRecord(s, rexId, tracked.recordIds[0] ?? '');
        expect(JSON.stringify(rec.body)).toContain(created.body.contactId);
      }),
    );

    it(
      '[US-058] [FR-176] New contact only on confirmation: choosing "create the contact" creates exactly one',
      whenFake(mode, async () => {
        const { s } = suite;
        const list = await api<{ items: ContactBody[] }>(s.rt, 'GET', contactsPath(), {
          token: token(s),
        });
        for (const c of list.body.items.filter((x) => x.clinicName === 'Demo Vet Clinic')) {
          contacts.track(c.contactId);
        }
        await contacts.cleanup(); // remove the clinic created above so the next import sees an unknown one
        const before = await count();
        const c = await runImport(
          suite,
          { target: target(), files: [fixture('passport-legacy-rabies.png')] },
          'create contact',
        );
        const proposal = oneProposal(await mustReview(s, c.importId), 'rabies_vaccination');
        expect(proposal.vetMatch?.kind).toBe('none');
        const choose = await patchProposal(s, c.importId, proposal, {
          duplicateAction: 'add',
          vetContact: { createContact: true },
        });
        expect(choose.status, JSON.stringify(choose.body)).toBe(200);
        expect((await acceptProposal(s, c.importId, choose.body)).ok).toBe(true);
        const res = await confirmUntilDone(s, c.importId, { disc3: true, keepOriginals: false });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        await trackConfirmed(suite, c.importId, () => rexId);
        expect(res.body.createdContacts).toBe(1);
        expect(await count()).toBe(before + 1);
        const review = await mustReview(s, c.importId);
        const createdId = review.proposals.find((p) => p.result?.createdContactId !== undefined)
          ?.result?.createdContactId;
        expect(createdId).toBeDefined();
        contacts.track(createdId ?? '');
      }),
    );
  },
);
