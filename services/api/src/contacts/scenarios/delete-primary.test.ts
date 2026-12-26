// Contact delete and the primary vet of pets [US-058] [FR-174] [FR-176] [NFR-034] (T026): the delete clears the primary vet
// of every pet that names the contact and leaves the texts of the records; races with the primary vet route, a lagging
// GSI1, crashes at every write, and a stale If-Match. Real contacts services over the in-memory world of the documents suite.
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PET,
  PET2,
  SUB,
  createWorld,
  disposeWorld,
  newRecordId,
  seedBasics,
  seedRecord,
  type World,
} from '../../documents/scenarios/world.ts';
import { ConflictError, NotFoundError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { setPrimaryVet } from '../primary-vet.ts';
import { contactExists } from '../repository.ts';
import { createContact, deleteContact, getContact, listContacts } from '../service.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: World;
let keySeq = 0;

beforeEach(() => {
  world = createWorld(ddb, s3);
  seedBasics(world);
});
afterEach(() => {
  disposeWorld();
  expectAllCommandsSafe(ddb);
});

const create = async (over: Record<string, unknown> = {}): Promise<string> => {
  keySeq += 1;
  const { contact } = await createContact(
    SUB,
    { clinicName: 'Clinique du Parc', vetName: 'Dr Martin', phone: '04 78 00 00 00', ...over },
    { idempotencyKey: `contact-key-${String(keySeq).padStart(8, '0')}`, now: world.clock.now },
  );
  return contact.contactId;
};
const del = (contactId: string, expectedVersion = 1) =>
  deleteContact(SUB, contactId, { expectedVersion, now: world.clock.now });
const primaryOf = (petId: string): unknown =>
  world.table.get(`PET#${petId}`, 'META')?.primaryVetContactId;
const contactsCount = (): number =>
  Number(world.table.get(`USER#${SUB}`, 'COUNTERS')?.contactsCount ?? 0);

describe('[FR-174] contact delete clears the primary vets and keeps the record texts', () => {
  it('[US-058] both pets cleared, contact and counter gone, the visit keeps its vet and clinic text', async () => {
    const contactId = await create({ primaryForPetIds: [PET, PET2] });
    const recordId = newRecordId();
    seedRecord(world, PET, recordId, { category: 'visit', vetContactId: contactId });
    const record = structuredClone(world.table.get(`PET#${PET}`, `REC#${recordId}`));
    const petVersion = world.table.get(`PET#${PET}`, 'META')!.version;
    expect(primaryOf(PET)).toBe(contactId);
    expect(contactsCount()).toBe(1);

    await del(contactId);

    expect(primaryOf(PET)).toBeUndefined();
    expect(primaryOf(PET2)).toBeUndefined();
    expect(world.table.get(`PET#${PET}`, 'META')!.version).toBe(petVersion);
    expect(await contactExists(SUB, contactId)).toBe(false);
    expect(contactsCount()).toBe(0);
    expect(world.table.get(`PET#${PET}`, `REC#${recordId}`)).toEqual(record);
    expect(world.table.get(`PET#${PET}`, `REC#${recordId}`)).toMatchObject({
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
    });
    await expect(getContact(SUB, contactId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listContacts(SUB)).toEqual([]);
  });

  it('[FR-174] only the pets naming this contact are cleared; another contact stays primary elsewhere', async () => {
    const a = await create({ primaryForPetIds: [PET] });
    const b = await create({ clinicName: 'Clinique des Lilas', primaryForPetIds: [PET2] });
    await del(a);
    expect(primaryOf(PET)).toBeUndefined();
    expect(primaryOf(PET2)).toBe(b);
    expect((await listContacts(SUB)).map((c) => c.contactId)).toEqual([b]);
  });

  it('[FR-213] a stale If-Match is 409 and clears nothing', async () => {
    const contactId = await create({ primaryForPetIds: [PET] });
    await expect(del(contactId, 9)).rejects.toBeInstanceOf(ConflictError);
    expect(primaryOf(PET)).toBe(contactId);
    expect(await contactExists(SUB, contactId)).toBe(true);
  });
});

describe('[NFR-034] races and lag', () => {
  it.each(Array.from({ length: 16 }, (_, i) => i))(
    'a primary-vet PUT racing the delete (interleaving %i): the contact is gone and a leftover id reads as none',
    async (seed) => {
      const contactId = await create({ primaryForPetIds: [PET] });
      world.jitter(seed);
      const results = await Promise.allSettled([
        del(contactId),
        setPrimaryVet(SUB, PET2, contactId),
      ]);
      world.jitter(undefined);
      expect(results[0].status).toBe('fulfilled');
      if (results[1].status === 'rejected') {
        expect(results[1].reason).toBeInstanceOf(NotFoundError);
        expect((results[1].reason as NotFoundError).details).toMatchObject({
          reason: 'contact_not_found',
        });
      }
      expect(await contactExists(SUB, contactId)).toBe(false);
      expect(primaryOf(PET)).toBeUndefined();
      // the PUT that lost cannot be replayed, and a leftover id (the documented sub-second window) reads as none
      await expect(setPrimaryVet(SUB, PET2, contactId)).rejects.toBeInstanceOf(NotFoundError);
      await expect(setPrimaryVet(SUB, PET2, null)).resolves.toEqual({ petId: PET2 });
      expect(primaryOf(PET2)).toBeUndefined();
    },
  );

  it('a GSI1 that lags behind a just-set primary leaves a dangling id that reads as none, and clearing works', async () => {
    const contactId = await create();
    world.table.freezeGsi(); // the index has not seen the next write yet
    await setPrimaryVet(SUB, PET, contactId);
    await del(contactId);
    world.table.thawGsi();
    expect(primaryOf(PET)).toBe(contactId); // dangling
    expect(await contactExists(SUB, contactId)).toBe(false); // what the readers test
    await expect(setPrimaryVet(SUB, PET, null)).resolves.toEqual({ petId: PET });
    expect(primaryOf(PET)).toBeUndefined();
  });

  it('a crash before or after every write, then the retried DELETE: contact gone, counter back, a leftover primary id is dangling (reads as none)', async () => {
    let points = 0;
    for (let k = 1; k < 20; k += 1) {
      for (const when of ['before', 'after'] as const) {
        world = createWorld(ddb, s3);
        seedBasics(world);
        const contactId = await create({ primaryForPetIds: [PET, PET2] });
        world.crashAt(k, when);
        let crashed = false;
        await del(contactId).catch(() => {
          crashed = true;
        });
        const writes = world.mutations();
        world.resetCounts();
        const label = `crash ${when} write ${k}`;
        if (crashed) {
          await del(contactId).catch((e: unknown) => {
            expect(e, label).toBeInstanceOf(NotFoundError); // the final transaction had already committed
          });
        }
        expect(await contactExists(SUB, contactId), label).toBe(false);
        // The conditional delete runs first (MINOR-4) and the pets are cleared best effort afterwards: a failed clean-up
        // leaves a dangling id, which readers treat as none.
        for (const petId of [PET, PET2]) {
          expect([undefined, contactId], label).toContain(primaryOf(petId));
        }
        expect(contactsCount(), label).toBe(0);
        points += 1;
        if (!crashed && writes < k) {
          expect(points).toBeGreaterThan(4);
          return;
        }
      }
    }
    throw new Error('crash matrix did not terminate');
  });
});
