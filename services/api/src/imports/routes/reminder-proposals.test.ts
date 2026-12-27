// Tests of the reminder proposal routes and decisions (CL-28, D13) [US-049] [FR-146] [FR-147] [NFR-010].
// The 004/005 series creators are mocked here (their own suites cover them); the assertions are on the deterministic
// keys they receive, on the stored decision and on the record links.
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { resetDocClient } from '../../platform/ddb.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import {
  ConflictError,
  NotFoundError,
  ResourceReadOnlyError,
  ValidationError,
} from '../../platform/errors.ts';
import {
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../../platform/middleware/session-guard.ts';
import { httpRouter } from '../../platform/router.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { boosterSeriesId, createBoosterSeries } from '../../records/linked-series.ts';
import { courseSeriesId } from '../../records/courses.ts';
import { createDoseSeries } from '../../reminders/doses.ts';
import { editOccurrence } from '../../reminders/occurrences.ts';
import { createSeries, getOccurrenceItem } from '../../reminders/series.ts';
import {
  IMPORT,
  NOW,
  OTHER_SUB,
  PET,
  PROPOSAL,
  SUB,
  at,
  importMeta,
  installFake,
  occurrence,
  pet,
  profile,
  put,
  recordId,
  savedRecord,
  type Store,
} from '../reminder-proposals.test-helpers.ts';
import { importRecordKey, reminderProposalIdOf } from '../reminder-proposals.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import {
  decideReminderProposal,
  listReminderProposalViews,
  reminderProposalRoutes,
} from './reminder-proposals.ts';

vi.mock('../../records/linked-series.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createBoosterSeries: vi.fn(),
}));
vi.mock('../../reminders/series.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSeries: vi.fn(),
  getOccurrenceItem: vi.fn(),
}));
vi.mock('../../reminders/doses.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createDoseSeries: vi.fn(),
}));
vi.mock('../../reminders/occurrences.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  editOccurrence: vi.fn(),
}));

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.clearAllMocks();
});

let store: Store;
const MANUAL = idFromKey(SUB, 'reminder', 'manual');

const rpId = (n: number, kind: 'booster' | 'doses' | 'recurrence'): string =>
  reminderProposalIdOf(SUB, IMPORT, PROPOSAL(n), kind);

const rprop = (
  n: number,
  kind: 'booster' | 'doses' | 'recurrence',
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  ...keys.reminderProposal(IMPORT, rpId(n, kind)),
  entityType: 'ReminderProposal',
  proposalId: PROPOSAL(n),
  kind,
  action: 'create',
  petId: PET,
  recordId: recordId(n),
  category:
    kind === 'recurrence' ? 'antiparasitic' : kind === 'doses' ? 'medication' : 'vaccination',
  title: 'Rabies booster',
  dueDate: '2027-02-28',
  leadDays: [60, 30, 7],
  decision: 'undecided',
  version: 1,
  ...over,
});
const stored = (n: number, kind: 'booster' | 'doses' | 'recurrence') =>
  at(store, keys.reminderProposal(IMPORT, rpId(n, kind)))!;
const decide = (
  n: number,
  kind: 'booster' | 'doses' | 'recurrence',
  body: Parameters<typeof decideReminderProposal>[0]['body'],
  sub = SUB,
) =>
  decideReminderProposal({
    sub,
    importId: IMPORT,
    reminderProposalId: rpId(n, kind),
    body,
    now: NOW,
  });

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  store = new Map();
  put(store, importMeta({ status: 'confirmed' }));
  put(store, profile());
  put(store, pet());
  installFake(ddb, store);
  vi.mocked(createBoosterSeries).mockImplementation((input) =>
    Promise.resolve({
      seriesId: boosterSeriesId(input.sub, `${input.idempotencyKey}`),
    } as Awaited<ReturnType<typeof createBoosterSeries>>),
  );
  vi.mocked(createSeries).mockImplementation((input) =>
    Promise.resolve({
      seriesId: idFromKey(input.sub, 'reminder', input.idempotencyKey),
    } as Awaited<ReturnType<typeof createSeries>>),
  );
  vi.mocked(createDoseSeries).mockImplementation((input) =>
    Promise.resolve({
      seriesId: idFromKey(input.sub, 'dose', input.key),
    } as Awaited<ReturnType<typeof createDoseSeries>>),
  );
  vi.mocked(editOccurrence).mockResolvedValue({} as Awaited<ReturnType<typeof editOccurrence>>);
});

const vaccinationRecord = (n = 1, over: Record<string, unknown> = {}) =>
  put(
    store,
    savedRecord(n, 'vaccination', { valences: ['rabies'], validUntil: '2027-02-28', ...over }),
  );

describe('GET reminder proposals', () => {
  it('[FR-146] [US-049] lists the views of a confirmed import, soonest due date first', async () => {
    put(store, rprop(1, 'booster'));
    put(
      store,
      rprop(2, 'recurrence', {
        dueDate: '2027-01-10',
        title: 'Drontal treatment',
        interval: { unit: 'months', every: 3 },
      }),
    );
    const items = await listReminderProposalViews(SUB, IMPORT, NOW);
    expect(items.map((i) => i.kind)).toEqual(['recurrence', 'booster']);
    expect(items[0]).toMatchObject({
      interval: { unit: 'months', every: 3 },
      decision: 'undecided',
    });
  });

  it('[FR-146] empty before the import is confirmed; 404 for another user (NFR-010)', async () => {
    put(store, rprop(1, 'booster'));
    put(store, importMeta({ status: 'confirming' }));
    expect(await listReminderProposalViews(SUB, IMPORT, NOW)).toEqual([]);
    await expect(listReminderProposalViews(OTHER_SUB, IMPORT, NOW)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[FR-146] expired reminder proposals are not listed', async () => {
    put(store, rprop(1, 'booster', { expiresAt: Math.floor(NOW.getTime() / 1000) - 1 }));
    expect(await listReminderProposalViews(SUB, IMPORT, NOW)).toEqual([]);
  });
});

describe('POST decision: booster', () => {
  it('[FR-146] [US-049] accept creates the booster with the deterministic key and links the record', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    const view = await decide(1, 'booster', { decision: 'accepted' });
    const key = importRecordKey(IMPORT, PROPOSAL(1));
    expect(createBoosterSeries).toHaveBeenCalledTimes(1);
    expect(createBoosterSeries).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: SUB,
        petId: PET,
        recordId: recordId(1),
        idempotencyKey: key,
        booster: { title: 'Rabies booster', dueDate: '2027-02-28', leadDays: [60, 30, 7] },
      }),
    );
    const seriesId = boosterSeriesId(SUB, key);
    expect(view).toMatchObject({ decision: 'accepted', createdSeriesId: seriesId });
    expect(stored(1, 'booster')).toMatchObject({
      decision: 'accepted',
      createdSeriesId: seriesId,
      version: 2,
    });
    expect(at(store, keys.healthRecord(PET, recordId(1)))).toMatchObject({
      reminderSeriesId: seriesId,
    });
  });

  it('[FR-146] [US-049] accepting with edits creates the reminder with the owner values', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    const view = await decide(1, 'booster', {
      decision: 'accepted',
      edits: { title: 'Rage rappel', dueDate: '2027-02-20', leadDays: [14, 3, 14] },
    });
    expect(createBoosterSeries).toHaveBeenCalledWith(
      expect.objectContaining({
        booster: { title: 'Rage rappel', dueDate: '2027-02-20', leadDays: [14, 3] },
      }),
    );
    expect(view).toMatchObject({ title: 'Rage rappel', dueDate: '2027-02-20', leadDays: [14, 3] });
  });

  it('[FR-214] accept twice: one series (same key), the second answer is the stored state', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    const first = await decide(1, 'booster', { decision: 'accepted' });
    const second = await decide(1, 'booster', { decision: 'accepted' });
    expect(second).toEqual(first);
    expect(createBoosterSeries).toHaveBeenCalledTimes(1);
    expect(stored(1, 'booster').version).toBe(2);
  });

  it('[FR-214] two devices at once: both answer accepted, one series id', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    const [a, b] = await Promise.all([
      decide(1, 'booster', { decision: 'accepted' }),
      decide(1, 'booster', { decision: 'accepted' }),
    ]);
    expect(a.createdSeriesId).toBe(b.createdSeriesId);
    const keysUsed = new Set(
      vi.mocked(createBoosterSeries).mock.calls.map((c) => c[0].idempotencyKey),
    );
    expect(keysUsed.size).toBe(1);
    expect(stored(1, 'booster')).toMatchObject({ decision: 'accepted', version: 2 });
  });

  it('[FR-146] [US-049] decline creates nothing; a later accept answers 409 already_decided; the same decline is a replay', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    expect(await decide(1, 'booster', { decision: 'declined' })).toMatchObject({
      decision: 'declined',
    });
    expect(await decide(1, 'booster', { decision: 'declined' })).toMatchObject({
      decision: 'declined',
    });
    expect(createBoosterSeries).not.toHaveBeenCalled();
    expect(createSeries).not.toHaveBeenCalled();
    const err = await decide(1, 'booster', { decision: 'accepted' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResourceReadOnlyError);
    expect((err as ResourceReadOnlyError).details).toEqual({ reason: 'already_decided' });
    expect(at(store, keys.healthRecord(PET, recordId(1)))!.reminderSeriesId).toBeUndefined();
  });

  it('[FR-146] [US-049] declining every proposal creates no reminder', async () => {
    put(store, rprop(1, 'booster'));
    put(store, rprop(2, 'recurrence', { interval: { unit: 'months', every: 3 } }));
    await decide(1, 'booster', { decision: 'declined' });
    await decide(2, 'recurrence', { decision: 'declined' });
    expect(createBoosterSeries).not.toHaveBeenCalled();
    expect(createSeries).not.toHaveBeenCalled();
    expect(createDoseSeries).not.toHaveBeenCalled();
    expect(editOccurrence).not.toHaveBeenCalled();
  });

  it('[FR-146] accept after the proposal changed under the caller (version race) re-reads and still settles once', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    // The stored version moves between the read and the write: the update fails with the fresh undecided item.
    const original = at(store, keys.reminderProposal(IMPORT, rpId(1, 'booster')))!;
    let bumped = false;
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      const item = at(store, input.Key);
      if (!bumped && input.Key.SK.startsWith('RPROP#') && item !== undefined) {
        bumped = true;
        const snapshot = { ...item };
        put(store, { ...original, version: 2 });
        return { Item: snapshot };
      }
      return item === undefined ? {} : { Item: item };
    });
    const view = await decide(1, 'booster', { decision: 'accepted' });
    expect(view.decision).toBe('accepted');
    expect(stored(1, 'booster').version).toBe(3);
  });
});

describe('POST decision: recurrence', () => {
  it('[FR-146] accept creates the recurrence from the record key and links the record', async () => {
    put(
      store,
      rprop(1, 'recurrence', {
        title: 'Drontal treatment',
        dueDate: '2027-03-20',
        leadDays: [7, 0],
        interval: { unit: 'months', every: 3 },
      }),
    );
    put(store, savedRecord(1, 'antiparasitic', { date: '2026-12-20' }));
    const view = await decide(1, 'recurrence', {
      decision: 'accepted',
      edits: { dueDate: '2027-03-22' },
    });
    const key = `${importRecordKey(IMPORT, PROPOSAL(1))}#recurrence`;
    expect(createSeries).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: key,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- asymmetric matcher is typed any
        body: expect.objectContaining({
          petId: PET,
          category: 'antiparasitic',
          dueDate: '2027-03-22',
          recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
          leadDays: [7, 0],
          sourceRecordId: recordId(1),
        }),
      }),
    );
    expect(view.createdSeriesId).toBe(idFromKey(SUB, 'reminder', key));
    expect(at(store, keys.healthRecord(PET, recordId(1)))).toMatchObject({
      reminderSeriesId: idFromKey(SUB, 'reminder', key),
    });
  });
});

describe('POST decision: dose reminders (D26)', () => {
  const course = (over: Record<string, unknown> = {}) =>
    put(
      store,
      savedRecord(1, 'medication', {
        medication: 'Amoxicillin',
        dosageText: '1 tablet twice a day',
        schedule: { kind: 'times', times: ['08:00', '20:00'] },
        start: '2026-12-20',
        lastDay: '2027-01-05',
        doseEmails: true,
        ...over,
      }),
    );

  it('[FR-146] [US-049] accept creates the dose series of the course (course id) and sets doseSeriesId', async () => {
    put(store, rprop(1, 'doses', { title: 'Amoxicillin', dueDate: '2026-12-26', leadDays: [0] }));
    course();
    const view = await decide(1, 'doses', { decision: 'accepted' });
    expect(createDoseSeries).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: SUB,
        petId: PET,
        recordId: recordId(1),
        key: recordId(1),
        title: 'Amoxicillin',
        dosageText: '1 tablet twice a day',
        start: '2026-12-20',
        courseEnd: '2027-01-05',
        channels: ['inapp', 'email'],
      }),
    );
    expect(view.createdSeriesId).toBe(courseSeriesId(SUB, recordId(1)));
    expect(at(store, keys.healthRecord(PET, recordId(1)))).toMatchObject({
      doseSeriesId: courseSeriesId(SUB, recordId(1)),
    });
  });

  it('[FR-146] a record whose doseSeriesId is already the course series is not updated again', async () => {
    put(store, rprop(1, 'doses'));
    course({ doseSeriesId: courseSeriesId(SUB, recordId(1)) });
    await decide(1, 'doses', { decision: 'accepted' });
    expect(at(store, keys.healthRecord(PET, recordId(1)))!.version).toBe(1);
  });

  it('[FR-146] doses take no edits (400 edits_not_allowed), and a missing course is 404', async () => {
    put(store, rprop(1, 'doses'));
    course();
    const err = await decide(1, 'doses', { decision: 'accepted', edits: { title: 'x' } }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).details).toEqual({
      issues: [{ path: ['body', 'edits'], code: 'edits_not_allowed' }],
    });
    store.delete(
      `${keys.healthRecord(PET, recordId(1)).PK}|${keys.healthRecord(PET, recordId(1)).SK}`,
    );
    await expect(decide(1, 'doses', { decision: 'accepted' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(stored(1, 'doses').decision).toBe('undecided');
  });
});

describe('POST decision: update an equivalent reminder (FR-147)', () => {
  const update = () =>
    put(
      store,
      rprop(1, 'booster', {
        action: 'update',
        existing: {
          seriesId: MANUAL,
          occurrenceId: `${PET}.${MANUAL}.000001`,
          title: 'Rage',
          dueDate: '2027-03-01',
          version: 4,
        },
      }),
    );

  it('[FR-147] [US-049] accepting moves "Rage" from 2027-03-01 to 2027-02-28 through the 004 edit, no second reminder', async () => {
    update();
    vaccinationRecord();
    vi.mocked(getOccurrenceItem).mockResolvedValue(occurrence(MANUAL, '2027-03-01'));
    const view = await decide(1, 'booster', { decision: 'accepted' });
    expect(editOccurrence).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: SUB,
        ref: { petId: PET, seriesId: MANUAL, seq: 1 },
        expectedVersion: 4,
        body: { scope: 'this', changes: { dueDate: '2027-02-28' } },
      }),
    );
    expect(createBoosterSeries).not.toHaveBeenCalled();
    expect(view).toMatchObject({ decision: 'accepted', createdSeriesId: MANUAL });
    // the manual reminder belongs to someone else's record: the new record is not linked to it
    expect(at(store, keys.healthRecord(PET, recordId(1)))!.reminderSeriesId).toBeUndefined();
  });

  it('[FR-147] the owner can pick another date', async () => {
    update();
    vi.mocked(getOccurrenceItem).mockResolvedValue(occurrence(MANUAL, '2027-03-01'));
    await decide(1, 'booster', { decision: 'accepted', edits: { dueDate: '2027-02-26' } });
    expect(editOccurrence).toHaveBeenCalledWith(
      expect.objectContaining({ body: { scope: 'this', changes: { dueDate: '2027-02-26' } } }),
    );
  });

  it('[FR-147] the reminder changed meanwhile: 409 VERSION_CONFLICT, nothing edited, still undecided', async () => {
    update();
    vi.mocked(getOccurrenceItem).mockResolvedValue(
      occurrence(MANUAL, '2027-03-02', { version: 5 }),
    );
    const err = await decide(1, 'booster', { decision: 'accepted' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe('VERSION_CONFLICT');
    expect(editOccurrence).not.toHaveBeenCalled();
    expect(stored(1, 'booster').decision).toBe('undecided');
  });

  it('[FR-147] the reminder was done meanwhile: conflict; replay after a crash (already moved) settles without a second edit', async () => {
    update();
    vi.mocked(getOccurrenceItem).mockResolvedValue(
      occurrence(MANUAL, '2027-03-01', { state: 'done' }),
    );
    await expect(decide(1, 'booster', { decision: 'accepted' })).rejects.toBeInstanceOf(
      ConflictError,
    );
    vi.mocked(getOccurrenceItem).mockResolvedValue(
      occurrence(MANUAL, '2027-02-28', { version: 5 }),
    );
    const view = await decide(1, 'booster', { decision: 'accepted' });
    expect(view.decision).toBe('accepted');
    expect(editOccurrence).not.toHaveBeenCalled();
  });

  it('[FR-147] an update takes no title or lead edits; a missing occurrence is 404', async () => {
    update();
    await expect(
      decide(1, 'booster', { decision: 'accepted', edits: { leadDays: [1] } }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      decide(1, 'booster', { decision: 'accepted', edits: { title: 'x' } }),
    ).rejects.toBeInstanceOf(ValidationError);
    vi.mocked(getOccurrenceItem).mockResolvedValue(undefined);
    await expect(decide(1, 'booster', { decision: 'accepted' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('POST decision: access and states', () => {
  it('[NFR-010] another user, an unknown id, a foreign pet and an expired item are all 404', async () => {
    put(store, rprop(1, 'booster'));
    vaccinationRecord();
    await expect(decide(1, 'booster', { decision: 'declined' }, OTHER_SUB)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      decideReminderProposal({
        sub: SUB,
        importId: IMPORT,
        reminderProposalId: idFromKey(SUB, 'x', 'y'),
        body: { decision: 'declined' },
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    put(store, rprop(1, 'booster', { expiresAt: Math.floor(NOW.getTime() / 1000) - 5 }));
    await expect(decide(1, 'booster', { decision: 'declined' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    put(store, rprop(1, 'booster'));
    put(store, { ...pet(), ownerId: OTHER_SUB });
    await expect(decide(1, 'booster', { decision: 'accepted' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(createBoosterSeries).not.toHaveBeenCalled();
  });

  it('[FR-146] nothing can be decided before the import is confirmed (404)', async () => {
    put(store, importMeta({ status: 'confirming' }));
    put(store, rprop(1, 'booster'));
    await expect(decide(1, 'booster', { decision: 'declined' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('HTTP routes', () => {
  const handler = withPlatform(httpRouter(reminderProposalRoutes));
  const base = `/v1/imports/${IMPORT}/reminder-proposals`;

  beforeEach(() => {
    clearSessionCache();
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '1970-01-01T00:00:00.000Z',
        consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
      }),
    );
    setDefaultRateLimitDeps(() => ({
      client: { send: () => Promise.resolve({ Attributes: { count: 1 } }) },
      tableName: 'main',
      subjectHash: (_k, raw) => `h-${raw}`,
    }));
  });

  const call = (
    method: string,
    path: string,
    params: Record<string, string>,
    body?: unknown,
    sub = SUB,
  ) =>
    handler(
      jwtEvent({
        method,
        path,
        pathParameters: params,
        claims: accessClaims({ sub }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      lambdaContext(),
    ).then(asStructured);

  it('[FR-146] GET answers the list with no-store; empty for a not yet confirmed import', async () => {
    put(store, rprop(1, 'booster'));
    const res = await call('GET', base, { importId: IMPORT });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers['cache-control']).toBe('no-store');
    expect((bodyOf(res) as { items: unknown[] }).items).toHaveLength(1);
    put(store, importMeta({ status: 'confirming' }));
    expect(bodyOf(await call('GET', base, { importId: IMPORT }))).toEqual({ items: [] });
  });

  it('[NFR-010] GET and POST on another user import answer 404 with no oracle', async () => {
    put(store, rprop(1, 'booster'));
    const get = await call('GET', base, { importId: IMPORT }, undefined, OTHER_SUB);
    expect(get.statusCode).toBe(404);
    const post = await call(
      'POST',
      `${base}/${rpId(1, 'booster')}`,
      { importId: IMPORT, reminderProposalId: rpId(1, 'booster') },
      { decision: 'declined' },
      OTHER_SUB,
    );
    expect(post.statusCode).toBe(404);
  });

  it('[FR-146] POST declined answers 200 with the view', async () => {
    put(store, rprop(1, 'booster'));
    const res = await call(
      'POST',
      `${base}/${rpId(1, 'booster')}`,
      { importId: IMPORT, reminderProposalId: rpId(1, 'booster') },
      { decision: 'declined' },
    );
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      reminderProposalId: rpId(1, 'booster'),
      decision: 'declined',
    });
  });

  it.each([
    ['unknown decision', { decision: 'maybe' }],
    ['unknown key', { decision: 'accepted', extra: 1 }],
    ['edit title empty', { decision: 'accepted', edits: { title: '' } }],
    ['edit date invalid', { decision: 'accepted', edits: { dueDate: '2027-13-40' } }],
    ['six leads', { decision: 'accepted', edits: { leadDays: [1, 2, 3, 4, 5, 6] } }],
    ['missing decision', {}],
  ])('[FR-146] 400 for %s', async (_name, body) => {
    put(store, rprop(1, 'booster'));
    const res = await call(
      'POST',
      `${base}/${rpId(1, 'booster')}`,
      { importId: IMPORT, reminderProposalId: rpId(1, 'booster') },
      body,
    );
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as { code: string }).code).toBe('VALIDATION_FAILED');
  });

  it('[FR-146] 400 for a malformed path id', async () => {
    const res = await call('GET', `/v1/imports/not-an-id/reminder-proposals`, {
      importId: 'not-an-id',
    });
    expect(res.statusCode).toBe(400);
  });

  it('[FR-146] a decided proposal answers 409 RESOURCE_READ_ONLY already_decided for another decision', async () => {
    put(store, rprop(1, 'booster', { decision: 'declined' }));
    const res = await call(
      'POST',
      `${base}/${rpId(1, 'booster')}`,
      { importId: IMPORT, reminderProposalId: rpId(1, 'booster') },
      { decision: 'accepted' },
    );
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'already_decided' },
    });
  });

  it('[NFR-011] the decision route is rate limited on the imports write scope', () => {
    expect(IMPORT_WRITE_RATE_LIMIT).toMatchObject({
      scope: 'imports-write-sub',
      key: 'sub',
      limit: 900,
      windowSec: 3600,
    });
  });
});
