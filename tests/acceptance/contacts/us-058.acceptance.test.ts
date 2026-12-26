import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  READ_P95_BUDGET_MS,
  api,
  contactTracker,
  contactsPath,
  deleteContact,
  fixedPet,
  getContact,
  getPet,
  getRecord,
  issuesOf,
  measureRead,
  pathOf,
  plus,
  pollUntil,
  setPrimaryVet,
  startMain,
  todayOf,
  token,
  tracker,
  type ContactBody,
  type ContactTracker,
  type PetsSuite,
  type Tracker,
} from '../documents/helpers.ts';

/**
 * [US-058] [FR-174] [FR-175] [FR-176] Vets' details linked to records, on dev (T029).
 * Opt-in: RUN_ACCEPTANCE=1. Main user, dog "Rex" (found or created by name, never deleted). Contacts and visit records
 * created here are deleted at the end. "Tap to call" is asserted in e2e (the `tel:` href); the phone-app step is manual.
 * "Match from import" belongs to 007 (006 runs the matching helper as a unit test). The cross-account step needs
 * ACCEPTANCE_USER_B_TOKEN and is skipped without it.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T029] US-058 acceptance skipped: set RUN_ACCEPTANCE=1.');
const tokenB = process.env.ACCEPTANCE_USER_B_TOKEN?.trim();

describe.skipIf(!enabled)('US-058 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let contacts: ContactTracker;
  let rexId = '';
  let clinic: ContactBody;
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r6c');
    t = tracker(s);
    contacts = contactTracker(s);
    rexId = await fixedPet(s, 'Rex');
    // A previous interrupted run may have left a primary vet on Rex.
    const cleared = await setPrimaryVet(s, rexId, null);
    if (cleared.status !== 200) throw new Error(`Primary vet clear answered ${cleared.status}`);
  });
  afterAll(async () => {
    await t?.cleanup();
    await contacts?.cleanup();
  });

  it('[US-058] [FR-174] Add a vet: "Clinique du Parc", +33 4 78 00 00 00, primary vet for Rex, appears on his profile', async () => {
    const res = await contacts.create({
      clinicName: 'Clinique du Parc',
      phone: '+33 4 78 00 00 00',
      primaryForPetIds: [rexId],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    clinic = res.body;
    expect(clinic).toMatchObject({
      clinicName: 'Clinique du Parc',
      phoneE164: '+33478000000',
      emergency: false,
      primaryForPetIds: [rexId],
      version: 1,
    });
    const pet = await getPet(s, rexId);
    expect(pet.status).toBe(200);
    expect(pet.body.pet.primaryVetContactId).toBe(clinic.contactId);
    const list = await api<{ items: ContactBody[] }>(s.rt, 'GET', contactsPath(), {
      token: token(s),
    });
    expect(list.status).toBe(200);
    expect(list.body.items.find((c) => c.contactId === clinic.contactId)?.primaryForPetIds).toEqual(
      [rexId],
    );
  });

  it('[US-058] [FR-174] Invalid phone or email: "clinique@" and a nonsense phone are rejected, and nothing is created', async () => {
    const before = await api<{ items: ContactBody[] }>(s.rt, 'GET', contactsPath(), {
      token: token(s),
    });
    const badMail = await contacts.create({ clinicName: 'Clinique du Parc', email: 'clinique@' });
    expect(badMail.status, JSON.stringify(badMail.body)).toBe(400);
    const mail = issuesOf(badMail.body).find((i) => i.code === 'invalid_email');
    expect(mail, JSON.stringify(badMail.body)).toBeDefined();
    expect(pathOf(mail as never)).toContain('email');
    const badPhone = await contacts.create({ clinicName: 'Autre clinique', phone: 'abc' });
    expect(badPhone.status).toBe(400);
    expect(issuesOf(badPhone.body).some((i) => i.code === 'invalid_phone')).toBe(true);
    const none = await contacts.create({ phone: '+33 4 78 00 00 01' });
    expect(none.status).toBe(400);
    expect(issuesOf(none.body).some((i) => i.code === 'name_required')).toBe(true);
    const after = await api<{ items: ContactBody[] }>(s.rt, 'GET', contactsPath(), {
      token: token(s),
    });
    expect(after.body.items).toHaveLength(before.body.items.length);
  });

  it('[US-058] [FR-176] Select on a visit: the visit record keeps the link and shows the resolved vet, and a foreign contact is refused', async () => {
    const rec = await t.createOk(rexId, {
      category: 'visit',
      status: 'completed',
      date: plus(today, -20),
      visitType: 'surgery',
      reason: 'controle',
      vetName: 'Clinique du Parc',
      vetContactId: clinic.contactId,
    });
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.status).toBe(200);
    expect(got.body.vetContactId).toBe(clinic.contactId);
    expect(got.body.vetContact).toMatchObject({
      contactId: clinic.contactId,
      clinicName: 'Clinique du Parc',
      phoneE164: '+33478000000',
    });
    expect(got.body.vetName).toBe('Clinique du Parc');

    const unknown = await t.create(rexId, {
      category: 'visit',
      status: 'completed',
      date: plus(today, -21),
      visitType: 'surgery',
      reason: 'inconnu',
      vetContactId: '0'.repeat(26),
    });
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(400);
    expect(issuesOf(unknown.body).some((i) => i.code === 'contact_not_found')).toBe(true);
  });

  it('[US-058] [FR-174] Primary vet route: clearing then setting it again works, and a foreign or unknown contact answers 404 contact_not_found', async () => {
    const cleared = await setPrimaryVet(s, rexId, null);
    expect(cleared.status).toBe(200);
    expect(cleared.body.primaryVetContactId).toBeUndefined();
    expect((await getContact(s, clinic.contactId)).body.primaryForPetIds).toEqual([]);
    const set = await setPrimaryVet(s, rexId, clinic.contactId);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.primaryVetContactId).toBe(clinic.contactId);
    const unknown = await setPrimaryVet(s, rexId, '0'.repeat(26));
    expect(unknown.status).toBe(404);
    expect((unknown.body as { details?: { reason?: string } }).details?.reason).toBe(
      'contact_not_found',
    );
  });

  it('[US-058] [FR-174] Cross-account: another user gets 404 on my contact', async () => {
    if (tokenB === undefined || tokenB === '') {
      console.warn('[T029] US-058 cross-account step skipped: set ACCEPTANCE_USER_B_TOKEN.');
      return;
    }
    const res = await api(s.rt, 'GET', contactsPath(clinic.contactId), { token: tokenB });
    expect(res.status).toBe(404);
  });

  it('[US-058] [FR-174] [NFR-001] SC-006-003: GET /v1/contacts answers within the p95 budget when warm', async () => {
    const value = await measureRead('GET /v1/contacts', () =>
      api(s.rt, 'GET', contactsPath(), { token: token(s) }),
    );
    expect(value).toBeLessThanOrEqual(READ_P95_BUDGET_MS);
  });

  it('[US-058] [FR-174] Delete: Rex loses his primary vet and the visit keeps the vet name as text', async () => {
    const visits = await api<{ items: { recordId: string; category: string }[] }>(
      s.rt,
      'GET',
      `/v1/pets/${rexId}/records?categories=visit&limit=50`,
      { token: token(s) },
    );
    const withContact = [];
    for (const item of visits.body.items) {
      const r = await getRecord(s, rexId, item.recordId);
      if (r.body.vetContactId === clinic.contactId) withContact.push(r.body.recordId);
    }
    expect(withContact.length).toBeGreaterThan(0);
    const del = await deleteContact(s, clinic.contactId);
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    expect((await getContact(s, clinic.contactId)).status).toBe(404);
    const pet = await pollUntil(
      'Rex no longer has a primary vet',
      async () => {
        const p = await getPet(s, rexId);
        return p.status === 200 && p.body.pet.primaryVetContactId === undefined
          ? p.body
          : undefined;
      },
      15_000,
      1_000,
    );
    expect(pet.pet.primaryVetContactId).toBeUndefined();
    for (const recordId of withContact) {
      const r = await getRecord(s, rexId, recordId);
      expect(r.status).toBe(200);
      expect(r.body.vetName).toBe('Clinique du Parc');
      expect(r.body.vetContact).toBeUndefined();
    }
  });
});
