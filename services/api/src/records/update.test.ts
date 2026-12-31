// Tests of the record edit (AP-13 refined; CL-02, CL-11, CL-14, CL-15) [FR-062] [FR-078] [FR-082] [FR-213]
// [NFR-019] [NFR-034].
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RecordPatchSchema, type RecordPatch } from '@truffe-pet-health/shared/api/records';
import { vaccinationStatus } from '@truffe-pet-health/shared/records/vaccination-status';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConflictError,
  InternalError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { buildRecordItem } from './repository.ts';
import {
  NOW,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SUB,
  conditionFailed,
  echoUpdates,
  makeRecord,
  seedRecord,
  setupDb,
} from './test-helpers.ts';
import { updateRecord } from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const patch = (input: Record<string, unknown>) => RecordPatchSchema.parse(input);
const run = (
  body: RecordPatch,
  over: { sub?: string; expectedVersion?: number } = {},
  extensions = {},
) =>
  updateRecord(
    {
      sub: over.sub ?? SUB,
      petId: PET,
      recordId: RECORD_ID,
      expectedVersion: over.expectedVersion ?? 1,
      body,
      now: NOW,
    },
    extensions,
  );
const updateCall = () => ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
const sets = (): Record<string, unknown> => {
  const input = updateCall();
  const out: Record<string, unknown> = {};
  for (const [placeholder, attr] of Object.entries(input.ExpressionAttributeNames!)) {
    const value: unknown = input.ExpressionAttributeValues![placeholder.replace('#', ':')];
    if (value !== undefined && placeholder.startsWith('#f')) out[attr] = value;
  }
  return out;
};
const removes = (): string[] => {
  const input = updateCall();
  const part = input.UpdateExpression!.split(' REMOVE ')[1];
  return (part ?? '')
    .split(', ')
    .filter((p) => p !== '')
    .map((p) => input.ExpressionAttributeNames![p]!);
};

const vaccination = (over: Record<string, unknown> = {}) => makeRecord(over);
let stored: ReturnType<typeof makeRecord>;
const install = (record = vaccination()) => {
  stored = record;
  seedRecord(ddb, record);
  echoUpdates(ddb, record);
};

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setupDb(ddb);
  install();
});

describe('fields and search text (CL-14)', () => {
  it('[FR-082] sets the fields with the version and owner conditions and rewrites the search text', async () => {
    const view = await run(
      patch({ category: 'vaccination', notes: 'Rappel annuel', batch: 'A123' }),
    );
    expect(updateCall()).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` },
      ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #version = :expected',
      ExpressionAttributeValues: expect.objectContaining({
        ':expected': 1,
        ':sub': SUB,
      }) as unknown,
    });
    expect(updateCall().UpdateExpression).toContain('#version = #version + :one');
    expect(sets()).toMatchObject({
      notes: 'Rappel annuel',
      batch: 'A123',
      searchText: 'nobivac a123 dr martin rappel annuel',
    });
    expect(removes()).toEqual([]);
    expect(view).toMatchObject({ version: 2, notes: 'Rappel annuel', batch: 'A123' });
    expect(view).not.toHaveProperty('searchText');
  });

  it('[FR-080] a date change rewrites both LSI keys in the same update', async () => {
    await run(patch({ category: 'vaccination', date: '2026-04-15' }));
    expect(sets()).toMatchObject({
      date: '2026-04-15',
      LSI1SK: `REC#2026-04-15#${RECORD_ID}`,
      LSI2SK: `REC#vaccination#2026-04-15#${RECORD_ID}`,
    });
  });

  it('[FR-082] an empty text removes the attribute, and the search text when nothing is left (T002 A1)', async () => {
    install(makeRecord({ attributes: { product: 'Nobivac', vetName: undefined } }));
    await run(patch({ category: 'vaccination', product: '' }));
    expect(removes()).toEqual(expect.arrayContaining(['product', 'searchText']));
    expect(sets()).not.toHaveProperty('searchText');
  });

  it('[FR-063] a null classification removes the owner value', async () => {
    install(makeRecord({ attributes: { rabiesClassification: 'booster' } }));
    await run(patch({ category: 'vaccination', rabiesClassification: null }));
    expect(removes()).toContain('rabiesClassification');
  });

  it('[FR-064] R-16: validUntil null removes the attribute and the view status follows', async () => {
    const view = await run(patch({ category: 'vaccination', validUntil: null }));
    expect(removes()).toContain('validUntil');
    expect(sets()).not.toHaveProperty('validUntil');
    expect(view).not.toHaveProperty('validUntil');
    // The validity status is derived at read time from the stored `validUntil`: with none left it is `no_end_date`.
    const statuses = vaccinationStatus(
      [
        {
          recordId: RECORD_ID,
          date: String(view.date),
          valences: ['rabies'],
          validUntil: view.validUntil as string | undefined,
        },
      ],
      'dog',
      '2026-12-01',
    );
    expect(statuses[0]?.status).toBe('no_end_date');
  });

  it('[FR-067] R-16: time null on an antiparasitic record removes the time and its zone', async () => {
    install(
      buildRecordItem({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        category: 'antiparasitic',
        date: '2026-11-01',
        attributes: {
          type: 'external',
          administeredBy: 'owner',
          time: '09:30',
          zone: 'Europe/Paris',
        },
        now: '2026-11-01T08:00:00.000Z',
      }),
    );
    const view = await run(patch({ category: 'antiparasitic', time: null }));
    expect(removes()).toEqual(expect.arrayContaining(['time', 'zone']));
    expect(sets()).not.toHaveProperty('time');
    expect(view).not.toHaveProperty('time');
  });

  it('[FR-063] [NFR-004] an update does not 5xx when only the classification inputs fail', async () => {
    install(makeRecord({ attributes: { valences: ['other'], isRabies: false } }));
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'IDENT' } }).rejects(new TypeError('down'));
    const view = await run(patch({ category: 'vaccination', valences: ['rabies'] }));
    expect(view.rabiesClassification?.value).toBe('unknown');
  });

  it('[FR-062] changing the valences rewrites isRabies and drops otherLabel without "other"', async () => {
    install(
      makeRecord({
        attributes: { valences: ['other'], isRabies: false, otherLabel: 'Bordetella' },
      }),
    );
    await run(patch({ category: 'vaccination', valences: ['rabies'] }));
    expect(sets()).toMatchObject({ isRabies: true, valences: ['rabies'] });
    expect(removes()).toContain('otherLabel');
  });

  it('[FR-067] a time is stored with the owner zone', async () => {
    install(
      buildRecordItem({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        category: 'antiparasitic',
        date: '2026-11-01',
        attributes: { type: 'external', administeredBy: 'owner' },
        now: '2026-11-01T08:00:00.000Z',
      }),
    );
    await run(patch({ category: 'antiparasitic', time: '09:30' }));
    expect(sets()).toMatchObject({ time: '09:30', zone: 'Europe/Paris' });
  });

  const withTimeAndZone = () =>
    install(
      buildRecordItem({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        category: 'antiparasitic',
        date: '2026-11-01',
        attributes: {
          type: 'external',
          administeredBy: 'owner',
          time: '09:30',
          zone: 'Europe/Dublin',
        },
        now: '2026-11-01T08:00:00.000Z',
      }),
    );

  it('[FR-167] timeZone is stored as zone', async () => {
    withTimeAndZone();
    const view = await run(patch({ category: 'antiparasitic', timeZone: 'America/New_York' }));
    expect(sets()).toMatchObject({ zone: 'America/New_York' });
    expect(sets()).not.toHaveProperty('timeZone');
    expect(view.timeZone).toBe('America/New_York');
  });

  it('[FR-167] clearing timeZone reverts zone to the profile zone', async () => {
    withTimeAndZone();
    const view = await run(patch({ category: 'antiparasitic', timeZone: null }));
    expect(sets()).toMatchObject({ zone: 'Europe/Paris' });
    expect(view.timeZone).toBe('Europe/Paris');
  });

  it('[FR-167] a patch without timeZone and time keeps the stored zone', async () => {
    withTimeAndZone();
    await run(patch({ category: 'antiparasitic', product: 'X' }));
    expect(sets()).not.toHaveProperty('zone');
  });
});

describe('validation on the merged record (CL-02, CL-03)', () => {
  it('[FR-064] moving the date to or after the stored "valid until" is refused', async () => {
    await expect(run(patch({ category: 'vaccination', date: '2027-03-01' }))).rejects.toMatchObject(
      {
        details: {
          issues: expect.arrayContaining([
            { path: ['body', 'validUntil'], code: 'valid_until_not_after_date' },
          ]) as unknown,
        },
      },
    );
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-063] a classification on a vaccination without rabies is refused', async () => {
    install(makeRecord({ attributes: { valences: ['distemper'], isRabies: false } }));
    await expect(
      run(patch({ category: 'vaccination', rabiesClassification: 'booster' })),
    ).rejects.toMatchObject({
      details: {
        issues: [{ path: ['body', 'rabiesClassification'], code: 'classification_not_rabies' }],
      },
    });
  });

  it('[FR-062] a date in the future is refused for a vaccination', async () => {
    await expect(run(patch({ category: 'vaccination', date: '2026-12-25' }))).rejects.toMatchObject(
      {
        details: {
          issues: expect.arrayContaining([
            { path: ['body', 'date'], code: 'date_in_future' },
          ]) as unknown,
        },
      },
    );
  });

  it('[FR-058] an antiparasitic type that the species refuses is refused', async () => {
    setupDb(ddb);
    const cat = setupDb(ddb);
    cat.pet = { ...cat.pet, species: 'cat' };
    const record = buildRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      category: 'antiparasitic',
      date: '2026-11-01',
      attributes: { type: 'external', administeredBy: 'owner' },
      now: '2026-11-01T08:00:00.000Z',
    });
    install(record);
    await expect(
      run(
        patch({
          category: 'antiparasitic',
          type: 'echinococcus',
          time: '10:00',
          vetName: 'M',
          clinic: 'C',
        }),
      ),
    ).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'type'], code: 'type_not_for_species' }] },
    });
  });

  it('[FR-082] a category that differs from the stored one is refused', async () => {
    await expect(run(patch({ category: 'condition', name: 'X' }))).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'category'], code: 'invalid_category' }] },
    });
  });
});

describe('optimistic locking (FR-213, CL-15)', () => {
  it('[FR-213] a stale If-Match answers 409 with the current view and writes nothing', async () => {
    const err = await run(patch({ category: 'vaccination', notes: 'x' }), {
      expectedVersion: 7,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { recordId: RECORD_ID, version: 1, product: 'Nobivac' },
    });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-213] a version lost between the read and the write answers 409 with the ALL_OLD item', async () => {
    ddb.reset();
    setupDb(ddb);
    seedRecord(ddb, stored);
    ddb
      .on(UpdateCommand)
      .rejects(conditionFailed({ ...stored, version: 2, notes: 'other device' }));
    const err = await run(patch({ category: 'vaccination', notes: 'mine' })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { version: 2, notes: 'other device' },
    });
  });

  it('[FR-213] overwrite: the retry with the current version succeeds', async () => {
    const view = await run(patch({ category: 'vaccination', notes: 'mine' }), {
      expectedVersion: 1,
    });
    expect(view.version).toBe(2);
  });
});

describe('ownership and pet status (CL-01)', () => {
  it('[NFR-010] a record of another owner, or a missing one, is 404', async () => {
    await expect(
      run(patch({ category: 'vaccination', notes: 'x' }), { sub: OTHER_SUB }),
    ).rejects.toBeInstanceOf(NotFoundError);
    ddb.reset();
    setupDb(ddb);
    await expect(run(patch({ category: 'vaccination', notes: 'x' }))).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[US-022] an archived pet is read-only', async () => {
    setupDb(ddb, { status: 'rehomed' });
    await expect(run(patch({ category: 'vaccination', notes: 'x' }))).rejects.toBeInstanceOf(
      ResourceReadOnlyError,
    );
  });
});

describe('condition (CL-11)', () => {
  const condition = (attributes: Record<string, unknown>, date = '2025-01-01') =>
    buildRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      category: 'condition',
      date,
      attributes: {
        name: 'Poulet',
        conditionType: 'allergy',
        status: 'active',
        since: '2025-01',
        ...attributes,
      },
      now: '2026-11-01T08:00:00.000Z',
    });

  it('[FR-078] resolving sets resolvedOn today, reactivating clears it', async () => {
    install(condition({}));
    await run(patch({ category: 'condition', status: 'resolved' }));
    expect(sets()).toMatchObject({ status: 'resolved', resolvedOn: '2026-12-24' });
    ddb.reset();
    setupDb(ddb);
    install(condition({ status: 'resolved', resolvedOn: '2026-06-01' }));
    await run(patch({ category: 'condition', status: 'active' }));
    expect(removes()).toContain('resolvedOn');
  });

  it('[FR-078] a new "since" rewrites the sort date and the LSI keys', async () => {
    install(condition({}));
    await run(patch({ category: 'condition', since: '2023-06' }));
    expect(sets()).toMatchObject({
      date: '2023-06-01',
      LSI1SK: `REC#2023-06-01#${RECORD_ID}`,
      LSI2SK: `REC#condition#2023-06-01#${RECORD_ID}`,
      since: '2023-06',
    });
    // The search text is unchanged: not rewritten.
    expect(sets()).not.toHaveProperty('searchText');
  });
});

describe('categories edited by T014 (extensions)', () => {
  it('[FR-074] a course or a planned visit without its editor is an internal error', async () => {
    install(makeRecord({ category: 'medication', attributes: { medication: 'X' } }));
    await expect(run(patch({ category: 'medication', notes: 'x' }))).rejects.toBeInstanceOf(
      InternalError,
    );
    install(
      makeRecord({ category: 'visit', status: 'planned', attributes: { visitType: 'check_up' } }),
    );
    await expect(run(patch({ category: 'visit', reason: 'x' }))).rejects.toBeInstanceOf(
      InternalError,
    );
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-074] the editors receive the context and their result becomes the view', async () => {
    const record = makeRecord({ category: 'medication', attributes: { medication: 'X' } });
    install(record);
    const updateCourse = vi.fn().mockResolvedValue({
      item: { ...record, notes: 'new', version: 2 },
      course: { state: 'active', lastDay: '2027-01-02' },
    });
    const view = await run(patch({ category: 'medication', notes: 'new' }), {}, { updateCourse });
    expect(updateCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: SUB,
        recordId: RECORD_ID,
        expectedVersion: 1,
        today: '2026-12-24',
        stored: record,
      }),
      expect.objectContaining({ category: 'medication' }),
    );
    expect(view).toMatchObject({ version: 2, course: { state: 'active', lastDay: '2027-01-02' } });
  });
});
