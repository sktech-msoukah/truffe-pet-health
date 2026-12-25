// Test fixture (not a test file) of the 005 depth suite T029: the REAL record services (create, update, stop, complete,
// cancel), the dose engine, the 004 occurrence actions, the materialiser, the sweep and the sender over ONE in-memory
// table (the 004 `FakeTable` of the scenario harness). Only AWS is faked: DynamoDB, SES (`deliver`), Cognito (`getEmail`).
// The 004 table is extended here, not changed: `Delete` items in transactions, `DeleteItem`, and the LSI1, LSI2 and GSI1
// reads of the record and reminder services.
import {
  DeleteCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import {
  RecordCreateSchema,
  RecordPatchSchema,
  type RecordCreate,
  type RecordView,
} from '@truffe-pet-health/shared/api/records';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { FakeTable, type Row } from '../../notifications/fake-table.ts';
import { seedPet } from '../../notifications/scenario.ts';
import {
  PET,
  SUB,
  resetWorld,
  type World,
  type WorldOptions,
} from '../../notifications/scenarios/harness.ts';
import { runQuery } from '../table-fake.test-helpers.ts';
import { createCourse, stopCourse, updateCourse } from '../courses.ts';
import {
  cancelAppointment,
  completeAppointment,
  planAppointment,
  updatePlannedVisit,
} from '../appointments.ts';
import { createRecord, type CreateRecordResult } from '../create.ts';
import { updateRecord } from '../update.ts';

export { PET, SUB };
export type { World };

interface Input {
  Key?: { PK: string; SK: string };
  ConditionExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
}

/** The 004 table, plus the `Delete` of a transaction (condition checked, then removed). */
class RecordsTable extends FakeTable {
  doDelete(input: Input): void {
    this.doCheck(input);
    this.rows.delete(FakeTable.key(input.Key!.PK, input.Key!.SK));
  }
}

/** Hooks run once, in order, just BEFORE the next transactions commit (an interleaving injected between a read and a write). */
const beforeTransact: (() => Promise<unknown>)[] = [];
export const beforeNextTransact = (hook: () => Promise<unknown>): void => {
  beforeTransact.push(hook);
};

/** Fresh table, profile and dog; call in `beforeEach`. */
export function resetRecordsWorld(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  options: WorldOptions = {},
): World & { table: RecordsTable } {
  beforeTransact.length = 0;
  const base = resetWorld(ddb, options);
  // `resetWorld` installed a plain FakeTable: swap its rows into a RecordsTable and install that one.
  const table = new RecordsTable();
  for (const [k, v] of base.table.rows) table.rows.set(k, v);
  ddb.reset();
  table.install(ddb);
  seedPet(table, { species: 'dog' });

  const transact = (input: {
    TransactItems: {
      Put?: Input & { Item: Row };
      Update?: Input;
      Delete?: Input;
      ConditionCheck?: Input;
    }[];
  }) => {
    const snapshot = new Map([...table.rows].map(([k, v]) => [k, structuredClone(v)]));
    const reasons: Row[] = [];
    let failed = false;
    for (const t of input.TransactItems) {
      try {
        if (t.Put !== undefined) table.doPut(t.Put);
        else if (t.Update !== undefined) table.doUpdate(t.Update);
        else if (t.Delete !== undefined) table.doDelete(t.Delete);
        else if (t.ConditionCheck !== undefined) table.doCheck(t.ConditionCheck);
        reasons.push({ Code: 'None' });
      } catch (error) {
        failed = true;
        const item = (error as { Item?: Row }).Item;
        reasons.push({
          Code: 'ConditionalCheckFailed',
          ...(item === undefined ? {} : { Item: item }),
        });
      }
    }
    if (failed) {
      table.rows.clear();
      for (const [k, v] of snapshot) table.rows.set(k, v);
      throw Object.assign(new Error('cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: reasons,
      });
    }
    return {};
  };
  ddb.on(TransactWriteCommand).callsFake(async (input: Parameters<typeof transact>[0]) => {
    const hook = beforeTransact.shift();
    if (hook !== undefined) await hook();
    return transact(input);
  });
  ddb.on(DeleteCommand).callsFake((input: Input) => {
    table.doDelete(input);
    return {};
  });
  const indexQuery = (input: Parameters<typeof runQuery>[1]) => {
    const values = { ...input.ExpressionAttributeValues };
    if (values[':prefix'] === undefined && values[':p'] !== undefined)
      values[':prefix'] = values[':p'];
    return runQuery(table.all(), { ...input, ExpressionAttributeValues: values });
  };
  for (const IndexName of ['LSI1', 'LSI2', 'GSI1']) {
    ddb.on(QueryCommand, { IndexName }).callsFake(indexQuery);
  }
  return { ...base, table };
}

// ---------------------------------------------------------------------------
// Drivers of the record services (what the router wires)
// ---------------------------------------------------------------------------

let keyCounter = 0;
export const nextKey = (): string => `records-scn-key-${String(++keyCounter).padStart(8, '0')}`;

export const recordIdOf = (key: string): string => idFromKey(SUB, 'record', key);

export const medication = (over: Record<string, unknown> = {}): RecordCreate =>
  RecordCreateSchema.parse({
    category: 'medication',
    medication: 'Amoxicilline',
    dosageText: '1 comprimé matin et soir, avec un repas',
    schedule: { kind: 'times', times: ['09:00'] },
    start: '2027-01-10',
    end: { type: 'days', count: 10 },
    doseEmails: false,
    ...over,
  });

export const plannedVisit = (over: Record<string, unknown> = {}): RecordCreate =>
  RecordCreateSchema.parse({
    category: 'visit',
    status: 'planned',
    date: '2027-02-10',
    time: '10:00',
    visitType: 'check_up',
    reason: 'Annual checkup',
    ...over,
  });

export const createRec = (
  body: RecordCreate,
  now: Date,
  key = nextKey(),
): Promise<CreateRecordResult> =>
  createRecord(
    { sub: SUB, petId: PET, idempotencyKey: key, body, now },
    { createCourse, planAppointment },
  );

export const patchRec = (
  recordId: string,
  expectedVersion: number,
  body: Record<string, unknown>,
  now: Date,
): Promise<RecordView> =>
  updateRecord(
    {
      sub: SUB,
      petId: PET,
      recordId,
      expectedVersion,
      body: RecordPatchSchema.parse(body),
      now,
    },
    { updateCourse, updatePlannedVisit },
  );

export const stopRec = (
  recordId: string,
  expectedVersion: number,
  stoppedOn: string,
  now: Date,
): Promise<RecordView> =>
  stopCourse({ sub: SUB, petId: PET, recordId, expectedVersion, body: { stoppedOn }, now });

export const completeRec = (
  recordId: string,
  expectedVersion: number,
  body: { date: string; visitType: string },
  now: Date,
): Promise<RecordView> =>
  completeAppointment({
    sub: SUB,
    petId: PET,
    recordId,
    expectedVersion,
    body: body as never,
    now,
  });

export const cancelRec = (
  recordId: string,
  expectedVersion: number,
  now: Date,
): Promise<RecordView> =>
  cancelAppointment({ sub: SUB, petId: PET, recordId, expectedVersion, now });

/** Id of the dose series of a record. */
export const doseSeriesIdOf = (recordId: string): string => idFromKey(SUB, 'dose', recordId);

/** The dose series of a record. */
export const seriesOf = (world: World, recordId: string): Row =>
  world.table.get(`PET#${PET}`, `RSER#${idFromKey(SUB, 'dose', recordId)}`)!;

/** Stored dose occurrences of a series, by seq. */
export const occurrences = (world: World, seriesId: string): Row[] =>
  world.table
    .all('OCC#')
    .filter((r) => r.seriesId === seriesId)
    .sort((a, b) => Number(a.seq) - Number(b.seq));

// ---------------------------------------------------------------------------
// Observers
// ---------------------------------------------------------------------------

export interface DoseView {
  state: string;
  currentSeq: number | undefined;
  courseEnd: string | undefined;
  /** Seqs of the stored pending dose occurrences. */
  pendingSeqs: number[];
  /** Slots of the pending entries (`NE#`), sorted. */
  pendingSlots: string[];
  /** Is the sparse GSI1 key of the active series still there? */
  inActiveIndex: boolean;
}

/** Everything the chain and the entries say about the dose series of `recordId`. */
export function doseView(world: World, recordId: string): DoseView {
  const series = seriesOf(world, recordId);
  const id = String(series.SK).slice('RSER#'.length);
  return {
    state: String(series.state),
    currentSeq: typeof series.currentSeq === 'number' ? series.currentSeq : undefined,
    courseEnd: typeof series.courseEnd === 'string' ? series.courseEnd : undefined,
    pendingSeqs: occurrences(world, id)
      .filter((o) => o.state === 'pending')
      .map((o) => Number(o.seq)),
    pendingSlots: world.table
      .all('NE#')
      .filter((e) => e.status === 'pending')
      .map((e) => String(e.slot))
      .sort(),
    inActiveIndex: series.GSI1PK !== undefined,
  };
}

/** The in-app dose notifications of the table, oldest first, as `dueDate dueTime`. */
export function doseNotifications(world: World): string[] {
  return world.table
    .all('NOTIF#')
    .filter((n) => n.titleKey === 'notifications.dose.due')
    .map((n) => {
      const p = n.params as { dueDate: string; dueTime: string };
      return `${p.dueDate} ${p.dueTime}`;
    })
    .sort();
}
