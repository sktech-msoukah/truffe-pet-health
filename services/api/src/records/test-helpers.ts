// Fixtures of the record domain tests (not a test file): builds on the 004 in-memory table of the reminder tests and
// adds the `REC` items, the pet `species` and the account language.
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { idFromKey } from '../platform/deterministic-id.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { PET, SUB, installDb, newDb, type Db } from '../reminders/test-helpers.ts';
import { buildRecordItem, type RecordItem } from './repository.ts';

export {
  NOW,
  OTHER_SUB,
  PET,
  SERIES,
  SUB,
  cancelled,
  conditionFailed,
  makeOcc,
  makeSeries,
  newDb,
  seed,
  wire,
} from '../reminders/test-helpers.ts';
export type { Db } from '../reminders/test-helpers.ts';

export const KEY = 'key-0123456789abcdef';
export const RECORD_ID = idFromKey(SUB, 'record', KEY);

/** A vaccination item as stored (version 1, dog). */
export const makeRecord = (over: Record<string, unknown> = {}): RecordItem => {
  const { attributes, ...rest } = over as { attributes?: Record<string, unknown> };
  return {
    ...buildRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      category: 'vaccination',
      date: '2026-03-01',
      attributes: {
        valences: ['rabies', 'distemper'],
        isRabies: true,
        product: 'Nobivac',
        vetName: 'Dr Martin',
        validUntil: '2027-03-01',
        ...attributes,
      },
      now: '2026-11-28T08:00:00.000Z',
    }),
    ...rest,
  };
};

/** The in-memory db: a dog, an account in English, optional records. */
export const setupDb = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  options: { language?: string; status?: string; records?: PlainItem[] } = {},
): Db => {
  const db = newDb();
  db.profile = { ...db.profile, language: options.language ?? 'en' };
  db.pet = {
    ...db.pet,
    PK: `PET#${PET}`,
    SK: 'META',
    species: 'dog',
    status: options.status ?? 'active',
  };
  installDb(ddb, db);
  for (const record of options.records ?? []) seedRecord(ddb, record);
  return db;
};

/** Makes `GetItem` of the record answer `record`. */
export const seedRecord = (ddb: AwsClientStub<DynamoDBDocumentClient>, record: PlainItem): void => {
  ddb
    .on(GetCommand, { Key: { PK: String(record.PK), SK: String(record.SK) } })
    .resolves({ Item: record });
};

/** `UpdateItem` answers `ALL_NEW`: the stored record with the command's SET and REMOVE applied. */
export const echoUpdates = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  stored: PlainItem,
): void => {
  ddb
    .on(UpdateCommand, { Key: { PK: String(stored.PK), SK: String(stored.SK) } })
    .callsFake(
      (input: {
        UpdateExpression: string;
        ExpressionAttributeNames: Record<string, string>;
        ExpressionAttributeValues: Record<string, unknown>;
      }) => {
        const out: PlainItem = { ...stored };
        const [setPart, removePart] = input.UpdateExpression.replace(/^SET /, '').split(' REMOVE ');
        for (const clause of (setPart ?? '').split(', ')) {
          const [name, value] = clause.split(' = ');
          if (name === '#version') {
            out.version = Number(stored.version) + 1;
          } else if (name !== undefined && value?.startsWith(':') === true) {
            out[input.ExpressionAttributeNames[name]!] = input.ExpressionAttributeValues[value];
          }
        }
        for (const name of (removePart ?? '').split(', ').filter((n) => n !== '')) {
          delete out[input.ExpressionAttributeNames[name]!];
        }
        return { Attributes: out };
      },
    );
};
