// Tests of the reminder proposal derivation (CL-28, D13) [FR-146] [FR-147] [FR-156] [US-049].
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { defaultBoosterLeadDays } from '@truffe-pet-health/shared/records/valences';
import { resetDocClient } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { courseSeriesId } from '../records/courses.ts';
import { setBatchWriteHooks } from './repository.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  EQUIVALENT_WINDOW_DAYS,
  RABIES_BOOSTER_LEADS,
  deriveReminderProposals,
  findPendingOccurrences,
  reminderProposalIdOf,
  toReminderProposalView,
} from './reminder-proposals.ts';
import {
  IMPORT,
  NOW,
  OTHER_SUB,
  PET,
  PROPOSAL,
  SUB,
  acceptedProposal,
  field,
  importMeta,
  installFake,
  occurrence,
  pet,
  profile,
  put,
  recordId,
  savedRecord,
  series,
  type Store,
} from './reminder-proposals.test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

let store: Store;
const rprops = () =>
  [...store.values()]
    .filter((i) => String(i.SK).startsWith('RPROP#'))
    .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setBatchWriteHooks({ sleep: () => Promise.resolve(), random: () => 1 });
  store = new Map();
  put(store, importMeta());
  put(store, profile());
  put(store, pet());
  installFake(ddb, store);
});

const rabies = (n = 1, over: Record<string, unknown> = {}) => {
  put(store, acceptedProposal(n, 'rabies_vaccination'));
  put(
    store,
    savedRecord(n, 'vaccination', { valences: ['rabies'], validUntil: '2027-02-28', ...over }),
  );
};

describe('deriveReminderProposals: booster (CL-28 a)', () => {
  it('[FR-156] [FR-065] the import rabies leads equal the shared booster default (one source of 60/30/7)', () => {
    expect(RABIES_BOOSTER_LEADS).toEqual(defaultBoosterLeadDays(['rabies']));
    expect(RABIES_BOOSTER_LEADS).toEqual(defaultBoosterLeadDays(['other', 'rabies']));
  });

  it('[FR-146] [FR-156] [US-049] a rabies vaccination valid until 2027-02-28 proposes 60/30/7 and nothing is created', async () => {
    rabies();
    const count = await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(count).toBe(1);
    const [item] = rprops();
    expect(item).toMatchObject({
      entityType: 'ReminderProposal',
      kind: 'booster',
      action: 'create',
      petId: PET,
      recordId: recordId(1),
      category: 'vaccination',
      title: 'Rabies booster',
      dueDate: '2027-02-28',
      leadDays: [60, 30, 7],
      decision: 'undecided',
      version: 1,
    });
    expect(item!.SK).toBe(`RPROP#${reminderProposalIdOf(SUB, IMPORT, PROPOSAL(1), 'booster')}`);
    expect(item!.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 30 * 86_400);
    // the RPROP# never carries an unread value and no series was written
    expect([...store.values()].some((i) => String(i.SK).startsWith('RSER#'))).toBe(false);
  });

  it('[FR-146] another vaccine uses the owner default leads and a valences title', async () => {
    put(store, profile({ notify: { defaultLeadDays: [14, 3] } }));
    put(store, acceptedProposal(1, 'vaccination', { valencesText: field('CHPPiL') }));
    put(
      store,
      savedRecord(1, 'vaccination', {
        valences: ['distemper', 'parvovirus'],
        validUntil: '2027-06-01',
      }),
    );
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({
      kind: 'booster',
      title: 'CHPPiL booster',
      leadDays: [14, 3],
      dueDate: '2027-06-01',
    });
  });

  it('[FR-146] a past or missing validity gives no proposal', async () => {
    rabies(1, { validUntil: '2025-01-01' });
    put(store, acceptedProposal(2, 'vaccination'));
    put(store, savedRecord(2, 'vaccination', { valences: ['distemper'] }));
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    expect(rprops()).toHaveLength(0);
  });

  it('[FR-146] a validity that is today or earlier is not proposed; tomorrow is', async () => {
    rabies(1, { validUntil: '2026-12-26' });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    rabies(1, { validUntil: '2026-12-27' });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(1);
  });

  it('[FR-146] a record that already has a reminder is not proposed again', async () => {
    rabies(1, { reminderSeriesId: idFromKey(SUB, 'reminder', 'x') });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] rejected, skipped and unsaved proposals produce nothing', async () => {
    put(store, acceptedProposal(1, 'rabies_vaccination', {}, { decision: 'rejected' }));
    put(store, acceptedProposal(2, 'rabies_vaccination', {}, { createdRecordId: undefined }));
    put(store, acceptedProposal(3, 'rabies_vaccination')); // record missing in the table
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] a record of another owner is never read into a proposal (NFR-010)', async () => {
    rabies(1, { ownerId: OTHER_SUB });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] a merged record (mergedInto) is derived from the record it was merged into', async () => {
    put(
      store,
      acceptedProposal(
        1,
        'rabies_vaccination',
        {},
        { createdRecordId: undefined, mergedInto: recordId(9) },
      ),
    );
    put(store, savedRecord(9, 'vaccination', { valences: ['rabies'], validUntil: '2027-02-28' }));
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(1);
    expect(rprops()[0]).toMatchObject({ recordId: recordId(9) });
  });

  it('[FR-146] the pet comes from the group assignment, else from the pet created for the group', async () => {
    const created = idFromKey(SUB, 'pet', 'imp-x-new');
    put(store, importMeta({ groups: [{ groupId: 'g1', assignment: { kind: 'new_pet' } }] }));
    put(store, acceptedProposal(1, 'rabies_vaccination'));
    put(
      store,
      acceptedProposal(
        2,
        'identification',
        {},
        { createdRecordId: undefined, createdPetId: created },
      ),
    );
    put(store, {
      ...savedRecord(1, 'vaccination', { valences: ['rabies'], validUntil: '2027-02-28' }),
      ...keys.healthRecord(created, recordId(1)),
      petId: created,
    });
    put(store, { ...pet(), ...keys.pet(created) });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(1);
    expect(rprops()[0]).toMatchObject({ petId: created });
  });
});

describe('deriveReminderProposals: recurrence (CL-28 c)', () => {
  const antiparasitic = (fields: Record<string, unknown>, over: Record<string, unknown> = {}) => {
    put(store, acceptedProposal(1, 'antiparasitic', fields, over));
    put(store, savedRecord(1, 'antiparasitic', { product: 'Drontal', date: '2026-12-20' }));
  };

  it('[FR-146] "tous les 3 mois" proposes a recurrence every 3 months from the treatment date', async () => {
    antiparasitic({ intervalText: field('tous les 3 mois') });
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({
      kind: 'recurrence',
      action: 'create',
      category: 'antiparasitic',
      title: 'Drontal treatment',
      dueDate: '2027-03-20',
      interval: { unit: 'months', every: 3 },
      leadDays: [7, 0],
    });
  });

  it('[FR-146] no interval written on the document: no recurring reminder', async () => {
    antiparasitic({});
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] an interval that was not found or not readable is not used', async () => {
    antiparasitic({ intervalText: { status: 'not_readable', sources: [], requiresAck: true } });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] the interval the owner typed wins; an unparseable one gives nothing', async () => {
    antiparasitic(
      { intervalText: field('unclear') },
      { edited: { intervalText: 'every 2 weeks' } },
    );
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({
      interval: { unit: 'weeks', every: 2 },
      dueDate: '2027-01-03',
    });
    store.clear();
    put(store, importMeta());
    put(store, profile());
    put(store, pet());
    antiparasitic({ intervalText: field('when needed') });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] default leads that do not fit a short interval are dropped', async () => {
    put(store, profile({ notify: { defaultLeadDays: [7, 3, 0] } }));
    antiparasitic({ intervalText: field('every 5 days') }, {});
    put(store, savedRecord(1, 'antiparasitic', { date: '2026-12-26' }));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]!.leadDays).toEqual([3, 0]);
  });

  it('[FR-146] a recurrence whose first date is already past is not proposed', async () => {
    antiparasitic({ intervalText: field('every 1 week') });
    put(store, savedRecord(1, 'antiparasitic', { date: '2026-10-01' }));
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });
});

describe('deriveReminderProposals: dose reminders (CL-28 b, D26)', () => {
  const course = (over: Record<string, unknown> = {}) => {
    put(store, acceptedProposal(1, 'prescription'));
    put(
      store,
      savedRecord(1, 'medication', {
        medication: 'Amoxicillin',
        dosageText: '1 tablet',
        schedule: { kind: 'times', times: ['08:00', '20:00'] },
        start: '2026-12-20',
        lastDay: '2027-01-05',
        ...over,
      }),
    );
  };

  it('[FR-146] [US-049] a running course with a complete schedule proposes "Dose reminders", no dose series yet', async () => {
    course();
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({
      kind: 'doses',
      action: 'create',
      category: 'medication',
      title: 'Amoxicillin',
      dueDate: '2026-12-26',
      leadDays: [0],
    });
  });

  it('[FR-146] a course not started yet is proposed from its first day', async () => {
    course({ start: '2027-01-02', lastDay: '2027-01-10' });
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ kind: 'doses', dueDate: '2027-01-02' });
  });

  it('[FR-146] an ended, stopped, schedule-less or already scheduled course gives nothing', async () => {
    course({ lastDay: '2026-12-25' });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    course({ stoppedOn: '2026-12-24' });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    course({ schedule: undefined });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    course();
    put(store, series(courseSeriesId(SUB, recordId(1)), { kind: 'dose', managedBy: 'record' }));
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
  });

  it('[FR-146] an ongoing course (no last day) is proposed', async () => {
    course({ lastDay: undefined });
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(1);
  });
});

describe('deriveReminderProposals: equivalent reminder (FR-147)', () => {
  const MANUAL = idFromKey(SUB, 'reminder', 'manual');

  it('[FR-147] [US-049] a manual "Rage" due 2027-03-01 turns the booster of 2027-02-28 into an update', async () => {
    rabies();
    put(store, series(MANUAL));
    put(store, occurrence(MANUAL, '2027-03-01'));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({
      kind: 'booster',
      action: 'update',
      dueDate: '2027-02-28',
      existing: {
        seriesId: MANUAL,
        occurrenceId: `${PET}.${MANUAL}.000001`,
        title: 'Rage',
        dueDate: '2027-03-01',
        version: 4,
      },
    });
    expect(toReminderProposalView(rprops()[0]!)).toMatchObject({
      action: 'update',
      existing: { seriesId: MANUAL, title: 'Rage', dueDate: '2027-03-01' },
    });
  });

  it('[FR-147] the window is +-7 days: day 7 matches, day 8 does not', async () => {
    expect(EQUIVALENT_WINDOW_DAYS).toBe(7);
    rabies();
    put(store, series(MANUAL));
    put(store, occurrence(MANUAL, '2027-03-07'));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ action: 'update' });
    store.delete(`${String(rprops()[0]!.PK)}|${String(rprops()[0]!.SK)}`);
    put(store, occurrence(MANUAL, '2027-03-08'));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ action: 'create' });
  });

  it('[FR-147] a reminder of another category, a done occurrence, a cancelled series or a record-managed series is not equivalent', async () => {
    rabies();
    put(store, series(MANUAL));
    put(store, occurrence(MANUAL, '2027-03-01', { category: 'antiparasitic' }));
    const done = idFromKey(SUB, 'reminder', 'done');
    put(store, series(done));
    put(store, occurrence(done, '2027-03-01', { state: 'done' }));
    const cancelled = idFromKey(SUB, 'reminder', 'cancelled');
    put(store, series(cancelled, { state: 'cancelled' }));
    put(store, occurrence(cancelled, '2027-03-01'));
    const managed = idFromKey(SUB, 'dose', 'managed');
    put(store, series(managed, { managedBy: 'record' }));
    put(store, occurrence(managed, '2027-03-01'));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ action: 'create' });
    expect(rprops()[0]!.existing).toBeUndefined();
  });

  it('[FR-147] the closest equivalent wins', async () => {
    rabies();
    const far = idFromKey(SUB, 'reminder', 'far');
    put(store, series(far, { title: 'Far' }));
    put(store, occurrence(far, '2027-03-05', { title: 'Far' }));
    put(store, series(MANUAL));
    put(store, occurrence(MANUAL, '2027-03-01'));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]!.existing).toMatchObject({ seriesId: MANUAL });
  });

  it('findPendingOccurrences: LSI1 range, pet partition, consistent read, aliased names', async () => {
    put(store, series(MANUAL));
    put(store, occurrence(MANUAL, '2027-03-01'));
    const found = await findPendingOccurrences(PET, 'vaccination', '2027-02-21', '2027-03-07');
    expect(found).toHaveLength(1);
    expect(
      await findPendingOccurrences(PET, 'vaccination', '2027-03-02', '2027-03-07'),
    ).toHaveLength(0);
  });
});

describe('deriveReminderProposals: idempotency and writes', () => {
  it('[FR-214] [FR-146] a second derive converges on the same items (deterministic ids)', async () => {
    rabies(1);
    put(store, acceptedProposal(2, 'antiparasitic', { intervalText: field('every 3 months') }));
    put(store, savedRecord(2, 'antiparasitic', { date: '2026-12-20' }));
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(2);
    const first = rprops().map((i) => i.SK);
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(2);
    expect(rprops().map((i) => i.SK)).toEqual(first);
  });

  it('[FR-146] a decided reminder proposal is never reset by a re-run', async () => {
    rabies();
    await deriveReminderProposals(SUB, IMPORT, NOW);
    const [item] = rprops();
    put(store, { ...item!, decision: 'accepted', createdSeriesId: 'S' });
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ decision: 'accepted', createdSeriesId: 'S' });
  });

  it('[FR-146] nothing to propose writes nothing; a foreign or missing import returns 0', async () => {
    expect(await deriveReminderProposals(SUB, IMPORT, NOW)).toBe(0);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
    expect(await deriveReminderProposals(OTHER_SUB, IMPORT, NOW)).toBe(0);
  });

  it('[NFR-034] the puts go through one BatchWrite with the RPROP# keys of the import partition', async () => {
    rabies();
    await deriveReminderProposals(SUB, IMPORT, NOW);
    const calls = ddb.commandCalls(BatchWriteCommand);
    expect(calls).toHaveLength(1);
    const put0 = (
      calls[0]!.args[0].input.RequestItems!.main as {
        PutRequest: { Item: Record<string, unknown> };
      }[]
    )[0]!;
    expect(put0.PutRequest.Item.PK).toBe(`IMPORT#${IMPORT}`);
  });

  it('[FR-146] the view of a stored proposal has only contract fields', () => {
    const view = toReminderProposalView({
      SK: 'RPROP#ABC',
      kind: 'recurrence',
      action: 'create',
      petId: PET,
      recordId: recordId(1),
      title: 'T',
      dueDate: '2027-01-01',
      leadDays: [0],
      interval: { unit: 'weeks', every: 2 },
      decision: 'accepted',
      createdSeriesId: 'S1',
      proposalId: 'P',
      version: 2,
    });
    expect(Object.keys(view).sort()).toEqual(
      [
        'action',
        'createdSeriesId',
        'decision',
        'dueDate',
        'interval',
        'kind',
        'leadDays',
        'petId',
        'recordId',
        'reminderProposalId',
        'title',
      ].sort(),
    );
  });
});

describe('deriveReminderProposals: titles in the owner language (CL-28, NFR-023)', () => {
  it('[FR-146] [NFR-023] a French owner gets French titles from the imports catalogue', async () => {
    put(store, profile({ language: 'fr' }));
    rabies(1);
    put(store, acceptedProposal(2, 'antiparasitic', { intervalText: field('tous les 3 mois') }));
    put(store, savedRecord(2, 'antiparasitic', { product: 'Drontal', date: '2026-12-20' }));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    const titles = rprops().map((i) => i.title);
    expect(titles).toContain('Rappel antirabique');
    expect(titles).toContain('Traitement Drontal');
    expect(titles.some((t) => /rabies|booster|treatment/i.test(String(t)))).toBe(false);
  });

  it('[FR-146] [NFR-023] a profile without language falls back to French', async () => {
    put(store, profile({ language: undefined }));
    rabies(1);
    await deriveReminderProposals(SUB, IMPORT, NOW);
    expect(rprops()[0]).toMatchObject({ title: 'Rappel antirabique' });
  });

  it('[FR-146] [NFR-023] other vaccine and no product use the localised generic titles', async () => {
    put(store, profile({ language: 'fr' }));
    put(store, acceptedProposal(1, 'vaccination'));
    put(store, savedRecord(1, 'vaccination', { valences: [], validUntil: '2027-06-01' }));
    put(store, acceptedProposal(2, 'antiparasitic', { intervalText: field('tous les 3 mois') }));
    put(store, savedRecord(2, 'antiparasitic', { date: '2026-12-20' }));
    await deriveReminderProposals(SUB, IMPORT, NOW);
    const titles = rprops().map((i) => i.title);
    expect(titles).toContain('Rappel de vaccin');
    expect(titles).toContain('Traitement antiparasitaire');
  });
});
