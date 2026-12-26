// Tests of the record-document links (006-L, 006-M, 006-R; T002 amendments) [US-043] [FR-117] [FR-082] [NFR-034].
import { DynamoDBDocumentClient, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { setDocumentsClock } from './clock.ts';
import {
  linkDocument,
  removeLinkPair,
  unlinkAllForDocument,
  unlinkAllForRecord,
  unlinkDocument,
} from './links.ts';
import {
  DOC,
  NOW,
  OTHER_SUB,
  PET,
  PET2,
  REC,
  REC2,
  SUB,
  canceled,
  docItem,
  petMeta,
  recordItem,
  serve,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});

const input = { sub: SUB, petId: PET, recordId: REC, docId: DOC };
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const OK = { code: 'None' };
const FAIL = (item?: Record<string, unknown>) => ({
  code: 'ConditionalCheckFailed',
  ...(item && { item }),
});

beforeEach(() => {
  ddb.reset();
  setTransactSleep(() => Promise.resolve());
  setDocumentsClock(() => NOW);
  process.env.MAIN_TABLE_NAME = 'main';
  serve(ddb, [petMeta(), docItem(), recordItem()]);
  ddb.on(TransactWriteCommand).resolves({});
});

describe('[FR-117] link (006-L)', () => {
  it('[FR-117] a pet already on the document: 5 items, counters on both sides, no version bump, both pair items', async () => {
    const out = await linkDocument(input);
    expect(out).toEqual({ petId: PET, recordId: REC, docId: DOC, linkedAt: NOW.toISOString() });
    const items = txs()[0]!;
    expect(items).toHaveLength(5);
    expect(items[0]!.ConditionCheck!.Key).toEqual({ PK: `PET#${PET}`, SK: 'META' });
    expect(items[1]!.Update).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `REC#${REC}` },
      UpdateExpression: 'ADD #dlc :one',
    });
    expect(items[1]!.Update!.ConditionExpression).toContain('#dlc < :max');
    expect(items[2]!.Update!.UpdateExpression).toBe('ADD #linkCount :one');
    expect(items[2]!.Update!.ConditionExpression).toContain('contains(#petIds, :petId)');
    expect(items[3]!.Put!.Item!.SK).toBe(`LINK#REC#${REC}#DOC#${DOC}`);
    expect(items[4]!.Put!.Item!.SK).toBe(`LINK#DOC#${DOC}#REC#${REC}`);
    expect(items[3]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('[FR-117] a record of a pet the document does not name adds the pet: list_append, version bump, size guard, PDOC# with LSI1SK', async () => {
    serve(ddb, [petMeta(), docItem({ petIds: [PET2] }), recordItem()]);
    await linkDocument(input);
    const items = txs()[0]!;
    expect(items).toHaveLength(6);
    const update = items[2]!.Update!;
    expect(update.UpdateExpression).toContain('list_append(#petIds, :petList)');
    expect(update.UpdateExpression).toContain('#version :one');
    expect(update.ConditionExpression).toContain(
      'NOT contains(#petIds, :petId) AND size(#petIds) < :maxPets',
    );
    expect(items[3]!.Put!.Item).toMatchObject({
      SK: `PDOC#${DOC}`,
      LSI1SK: `PDOC#2026-03-14#${DOC}`,
    });
  });

  it('[FR-117] an existing link is a 200 replay with its stored date, even when the counters are at their maximum', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          OK,
          FAIL(recordItem()),
          FAIL(docItem()),
          FAIL({ linkedAt: '2026-12-01T00:00:00.000Z' }),
          OK,
        ]),
      );
    await expect(linkDocument(input)).resolves.toMatchObject({
      linkedAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('[FR-114] an archived pet is 409 pet_not_active, another account 404', async () => {
    serve(ddb, [petMeta({ status: 'deceased' }), docItem(), recordItem()]);
    await expect(linkDocument(input)).rejects.toMatchObject({
      details: { reason: 'pet_not_active' },
    });
    serve(ddb, [petMeta({ ownerId: OTHER_SUB }), docItem(), recordItem()]);
    await expect(linkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each(['pending_upload', 'processing', 'rejected', 'deleting'])(
    '[FR-121] a %s document cannot be linked (409 RESOURCE_READ_ONLY)',
    async (status) => {
      serve(ddb, [petMeta(), docItem({ status }), recordItem()]);
      await expect(linkDocument(input)).rejects.toMatchObject({ code: 'RESOURCE_READ_ONLY' });
      expect(txs()).toHaveLength(0);
    },
  );

  it('[NFR-010] a document of another account or a missing one is 404', async () => {
    serve(ddb, [petMeta()]);
    await expect(linkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-117] a missing record (or one of another owner) is 404', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([OK, FAIL(), OK, OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([OK, FAIL(recordItem(REC, { ownerId: OTHER_SUB })), OK, OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-117] a document deleted or no longer available between the read and the transaction is 404 / 409', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([OK, OK, FAIL(), OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([OK, OK, FAIL(docItem({ status: 'deleting' })), OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({
      details: { reason: 'document_deleting' },
    });
  });

  it('[FR-117] the 21st document of a record and the 21st record of a document are LIMIT_REACHED', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([OK, FAIL(recordItem(REC, { docLinkCount: 20 })), OK, OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'links_per_record', max: 20 },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([OK, OK, FAIL(docItem({ linkCount: 20 })), OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({
      details: { limit: 'links_per_document', max: 20 },
    });
  });

  it('[FR-117] an 11th pet is 400 too_many_pets', async () => {
    const pets = Array.from(
      { length: 10 },
      (_, i) => `PETPETPETPETPETPETPETPET${String(i).padStart(2, '0')}`,
    );
    serve(ddb, [petMeta(), docItem({ petIds: pets }), recordItem()]);
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([OK, OK, FAIL(docItem({ petIds: pets })), OK, OK, OK]));
    await expect(linkDocument(input)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ code: 'too_many_pets' }] },
    });
  });

  it('[NFR-034] a lost petIds branch (another writer attached the pet) re-reads once and succeeds', async () => {
    serve(ddb, [petMeta(), docItem({ petIds: [PET2] }), recordItem()]);
    let reads = 0;
    ddb.on(TransactWriteCommand).callsFake(() => {
      reads += 1;
      if (reads === 1) {
        serve(ddb, [petMeta(), docItem({ petIds: [PET2, PET] }), recordItem()]);
        throw canceled([OK, OK, FAIL(docItem({ petIds: [PET2, PET] })), OK, OK, OK]);
      }
      return {};
    });
    await expect(linkDocument(input)).resolves.toMatchObject({ docId: DOC });
    expect(txs()).toHaveLength(2);
    expect(txs()[1]!).toHaveLength(5);
  });
});

describe('[FR-117] unlink (006-M)', () => {
  it('[FR-117] deletes both items conditionally and decrements both counters in one transaction', async () => {
    await unlinkDocument(input);
    const items = txs()[0]!;
    expect(items.map((i) => Object.keys(i)[0])).toEqual(['Delete', 'Delete', 'Update', 'Update']);
    expect(items[0]!.Delete!.ConditionExpression).toBe('attribute_exists(PK)');
    expect(items[2]!.Update!.UpdateExpression).toBe('ADD #dlc :minusOne');
    expect(items[3]!.Update!.UpdateExpression).toBe('ADD #linkCount :minusOne');
    expect(items[3]!.Update!.ConditionExpression).toBe('attribute_exists(PK)');
  });

  it('[FR-117] no link: 204, no counter touched (the first delete failed)', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([FAIL(), OK, OK, OK]));
    await expect(unlinkDocument(input)).resolves.toBeUndefined();
    expect(txs()).toHaveLength(1);
  });

  it('[NFR-034] an orphan pair (the document is gone) is still deleted, without the missing item update', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(canceled([OK, OK, OK, FAIL()]))
      .resolves({});
    await unlinkDocument(input);
    expect(txs()).toHaveLength(2);
    expect(txs()[1]!).toHaveLength(3);
  });

  it("[FR-117] a record that is not the caller's is 404", async () => {
    serve(ddb, [petMeta(), recordItem(REC, { ownerId: OTHER_SUB })]);
    await expect(unlinkDocument(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('[FR-082] clean-ups (006-R, 006-N step 2)', () => {
  it('[FR-082] unlinkAllForRecord removes every pair of the record: 4 items per link, documents stay', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        { SK: `LINK#REC#${REC}#DOC#${DOC}`, linkedAt: 'x' },
        { SK: `LINK#REC#${REC}#DOC#DOC2DOC2DOC2DOC2DOC2DOC2DO`, linkedAt: 'y' },
      ],
    });
    await expect(unlinkAllForRecord({ sub: SUB, petId: PET, recordId: REC })).resolves.toBe(2);
    expect(txs()).toHaveLength(2);
    expect(txs()[0]).toHaveLength(4);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
      ConsistentRead: true,
      ExpressionAttributeValues: { ':prefix': `LINK#REC#${REC}#DOC#` },
    });
  });

  it('[FR-082] a record without link does nothing', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    await expect(unlinkAllForRecord({ sub: SUB, petId: PET, recordId: REC })).resolves.toBe(0);
    expect(txs()).toHaveLength(0);
  });

  it('[FR-118] unlinkAllForDocument removes the pairs of every pet, 3 items per link (the document counter is left alone)', async () => {
    ddb.on(QueryCommand).callsFake((i: { ExpressionAttributeValues: Record<string, string> }) => ({
      Items: [
        {
          SK: `LINK#DOC#${DOC}#REC#${i.ExpressionAttributeValues[':pk'] === `PET#${PET}` ? REC : REC2}`,
        },
      ],
    }));
    await expect(
      unlinkAllForDocument({ sub: SUB, docId: DOC, petIds: [PET, PET2] }),
    ).resolves.toEqual({ removed: 2, complete: true });
    expect(txs().every((t) => t.length === 3)).toBe(true);
  });

  it('[FR-118] unlinkAllForDocument stops when the budget says so and reports it incomplete', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [{ SK: `LINK#DOC#${DOC}#REC#${REC}` }, { SK: `LINK#DOC#${DOC}#REC#${REC2}` }],
    });
    let calls = 0;
    const out = await unlinkAllForDocument({
      sub: SUB,
      docId: DOC,
      petIds: [PET],
      shouldStop: () => ++calls > 1,
    });
    expect(out).toEqual({ removed: 1, complete: false });
  });

  it('[NFR-034] two writers removing the same pair never decrement twice: the loser gets false', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([FAIL(), OK, OK, OK]));
    await expect(removeLinkPair({ ...input, touchDoc: true, touchRecord: true })).resolves.toBe(
      false,
    );
  });
});
