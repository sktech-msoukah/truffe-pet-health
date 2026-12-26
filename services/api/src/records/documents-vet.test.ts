// Tests of the 006 integration in the records (T013): documents and vet contact in the record view (006-T), vet contact
// check on create and patch (FR-176), link clean-up on delete (006-R) [US-043] [US-058] [FR-117] [FR-176] [FR-062]
// [FR-075] [FR-082].
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { RecordCreateSchema, RecordPatchSchema } from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeContact } from '../contacts/test-helpers.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { createCourse } from './courses.ts';
import { createRecord } from './create.ts';
import { deleteRecord } from './delete.ts';
import { updateRecord } from './update.ts';
import {
  KEY,
  NOW,
  PET,
  RECORD_ID,
  SUB,
  conditionFailed,
  echoUpdates,
  makeRecord,
  seedRecord,
  setupDb,
} from './test-helpers.ts';
import { loadRecordView } from './view.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const CONTACT = '01JDX5K8Q2N3V4W5X6Y7Z8A9CC';
const DOC_A = '01JDX5K8Q2N3V4W5X6Y7Z8A9DA';
const DOC_B = '01JDX5K8Q2N3V4W5X6Y7Z8A9DB';

const seedContact = (): void => {
  ddb
    .on(GetCommand, { Key: { PK: `USER#${SUB}`, SK: `CONTACT#${CONTACT}` } })
    .resolves({ Item: makeContact({ contactId: CONTACT }) });
};
/** The link rows of the record (`Query` with the `LINK#REC#<recordId>#DOC#` prefix). */
const seedLinks = (...docIds: string[]): void => {
  ddb
    .on(QueryCommand, {
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':prefix': `LINK#REC#${RECORD_ID}#DOC#` },
    })
    .resolves({
      Items: docIds.map((d) => ({ PK: `PET#${PET}`, SK: `LINK#REC#${RECORD_ID}#DOC#${d}` })),
    });
};

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setupDb(ddb);
});

const VACCINATION = {
  category: 'vaccination',
  date: '2026-12-01',
  valences: ['distemper'],
  product: 'Nobivac DHPPi',
} as const;

describe('record view documents (006-T)', () => {
  it('[FR-117] skips the link queries when docLinkCount is 0 or absent', async () => {
    const view = await loadRecordView(makeRecord(), { today: '2026-12-26' });
    expect(view.documents).toEqual([]);
    await loadRecordView(makeRecord({ docLinkCount: 0 }), { today: '2026-12-26' });
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(0);
  });

  it('[FR-117] lists the linked documents with a projected BatchGetItem and hides docLinkCount', async () => {
    seedLinks(DOC_A, DOC_B);
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        main: [
          { SK: `DOC#${DOC_B}`, title: 'Passport scan', status: 'available', pages: 2 },
          { SK: `DOC#${DOC_A}`, title: 'Blood test', status: 'processing' },
        ],
      },
    });
    const view = await loadRecordView(makeRecord({ docLinkCount: 2 }), { today: '2026-12-26' });
    expect(view.documents.map((d) => d.docId).sort()).toEqual([DOC_A, DOC_B]);
    expect(view.documents.find((d) => d.docId === DOC_B)).toEqual({
      docId: DOC_B,
      title: 'Passport scan',
      status: 'available',
      pages: 2,
    });
    expect(view).not.toHaveProperty('docLinkCount');
    const input = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.main!;
    expect(input.ProjectionExpression).toContain('#status');
    expect(input.ExpressionAttributeNames).toMatchObject({
      '#status': 'status',
      '#pages': 'pages',
    });
  });

  it('[FR-117] leaves out a document that is gone', async () => {
    seedLinks(DOC_A);
    ddb.on(BatchGetCommand).resolves({ Responses: { main: [] } });
    const view = await loadRecordView(makeRecord({ docLinkCount: 1 }), { today: '2026-12-26' });
    expect(view.documents).toEqual([]);
  });
});

describe('record view vetContact (FR-176)', () => {
  it('[FR-176] resolves the contact of the caller', async () => {
    seedContact();
    const view = await loadRecordView(makeRecord({ vetContactId: CONTACT }), {
      today: '2026-12-26',
    });
    expect(view.vetContact).toEqual({
      contactId: CONTACT,
      clinicName: 'Clinique du Parc',
      vetName: 'Dr Martin',
      phoneE164: '+33478000000',
      email: 'accueil@clinique-du-parc.example',
      emergency: false,
    });
  });

  it('[FR-176] a dangling vetContactId gives no vetContact, and no id gives no read', async () => {
    const dangling = await loadRecordView(makeRecord({ vetContactId: CONTACT }), {
      today: '2026-12-26',
    });
    expect(dangling.vetContact).toBeUndefined();
    ddb.resetHistory();
    await loadRecordView(makeRecord(), { today: '2026-12-26' });
    expect(
      ddb
        .commandCalls(GetCommand)
        .filter((c) => String(c.args[0].input.Key!.SK).startsWith('CONTACT')),
    ).toHaveLength(0);
  });
});

describe('vetContactId on create and patch (FR-176)', () => {
  it('[FR-176] create stores a known contact', async () => {
    seedContact();
    const { record } = await createRecord({
      sub: SUB,
      petId: PET,
      idempotencyKey: KEY,
      body: RecordCreateSchema.parse({ ...VACCINATION, vetContactId: CONTACT }),
      now: NOW,
    });
    expect(record).toMatchObject({ vetContactId: CONTACT, vetContact: { contactId: CONTACT } });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[1]!.Put!.Item).toMatchObject({ vetContactId: CONTACT });
  });

  it.each([
    ['vaccination', VACCINATION],
    [
      'antiparasitic',
      {
        category: 'antiparasitic',
        date: '2026-12-01',
        type: 'external',
        product: 'X',
        administeredBy: 'owner',
      },
    ],
    [
      'visit',
      { category: 'visit', date: '2026-12-01', status: 'completed', visitType: 'check_up' },
    ],
    [
      'medication',
      {
        category: 'medication',
        medication: 'Metacam',
        dosageText: '1 ml',
        schedule: { kind: 'times', times: ['08:00'] },
        start: '2026-12-26',
        end: { type: 'days', count: 5 },
      },
    ],
  ])(
    '[FR-176] create refuses an unknown contact (%s) with contact_not_found and writes nothing',
    async (_n, body) => {
      const parsed = RecordCreateSchema.safeParse({ ...body, vetContactId: CONTACT });
      expect(parsed.success).toBe(true);
      await expect(
        createRecord(
          { sub: SUB, petId: PET, idempotencyKey: KEY, body: parsed.data!, now: NOW },
          { createCourse },
        ),
      ).rejects.toMatchObject({
        details: { issues: [{ path: ['body', 'vetContactId'], code: 'contact_not_found' }] },
      });
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    },
  );

  it('[FR-176] patch checks a new contact, then clears it with null (no read)', async () => {
    const stored = makeRecord({ vetContactId: CONTACT });
    seedRecord(ddb, stored);
    echoUpdates(ddb, stored);
    const run = (body: Record<string, unknown>) =>
      updateRecord({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        expectedVersion: 1,
        body: RecordPatchSchema.parse({ category: 'vaccination', ...body }),
        now: NOW,
      });
    await expect(run({ vetContactId: CONTACT })).rejects.toMatchObject({
      details: { issues: [{ path: ['body', 'vetContactId'], code: 'contact_not_found' }] },
    });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);

    ddb.resetHistory();
    await run({ vetContactId: null });
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toContain('REMOVE');
    expect(Object.values(input.ExpressionAttributeNames!)).toContain('vetContactId');
    expect(
      ddb
        .commandCalls(GetCommand)
        .some((c) => String(c.args[0].input.Key!.SK).startsWith('CONTACT')),
    ).toBe(false);
  });

  it('[FR-176] patch of a medication sets a known contact', async () => {
    seedContact();
    const stored = makeRecord({
      category: 'medication',
      SK: `REC#${RECORD_ID}`,
      attributes: {},
    });
    seedRecord(ddb, stored);
    await expect(
      updateRecord({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        expectedVersion: 1,
        body: RecordPatchSchema.parse({ category: 'medication', vetContactId: CONTACT }),
        now: NOW,
      }),
    ).rejects.not.toMatchObject({ details: { issues: [{ code: 'contact_not_found' }] } });
  });
});

describe('record delete link clean-up (006-R)', () => {
  const run = () =>
    deleteRecord({ sub: SUB, petId: PET, recordId: RECORD_ID, expectedVersion: 1, now: NOW });
  const index = (name: string): number =>
    ddb.calls().findIndex((c) => c.args[0].constructor.name === name);

  it('[FR-117] removes the links (transaction per link) BEFORE the record delete', async () => {
    seedRecord(ddb, makeRecord({ docLinkCount: 1 }));
    seedLinks(DOC_A);
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(DeleteCommand).resolves({});
    await expect(run()).resolves.toEqual({ status: 'deleted' });
    expect(index('TransactWriteCommand')).toBeGreaterThanOrEqual(0);
    expect(index('TransactWriteCommand')).toBeLessThan(index('DeleteCommand'));
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(4);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.ConditionExpression).toContain(
      'attribute_not_exists(#docLinkCount) OR #docLinkCount <= :zero',
    );
  });

  it('[FR-117] a link written in between fails the final delete: step 0 re-runs once and the delete is retried', async () => {
    seedRecord(ddb, makeRecord());
    seedLinks(DOC_A);
    ddb.on(TransactWriteCommand).resolves({});
    ddb
      .on(DeleteCommand)
      .rejectsOnce(conditionFailed({ ownerId: SUB, version: 1, docLinkCount: 1 }))
      .resolves({});
    await expect(run()).resolves.toEqual({ status: 'deleted' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(2);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });

  it('[FR-117] links that keep coming give 503 after one re-run, never a silent orphan', async () => {
    seedRecord(ddb, makeRecord());
    seedLinks(DOC_A);
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(DeleteCommand).rejects(conditionFailed({ ownerId: SUB, version: 1, docLinkCount: 1 }));
    await expect(run()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(2);
  });

  it('[FR-082] a version mismatch is still the 409 conflict (no re-run)', async () => {
    seedRecord(ddb, makeRecord());
    ddb.on(DeleteCommand).rejects(conditionFailed({ ownerId: SUB, version: 3, docLinkCount: 0 }));
    await expect(run()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });
});
