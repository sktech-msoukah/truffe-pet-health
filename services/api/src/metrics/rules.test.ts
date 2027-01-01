// Fixture tests of the aggregator rules, one per row of data-model 011 section 3 [US-070] [FR-206] [NFR-021].
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped stream fixtures */
import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBRecord } from 'aws-lambda';
import { describe, expect, it } from 'vitest';
import { importOriginAttributes } from '../records/create.ts';
import { effectOf, incrementKey, isTripUserEdit, type Increment } from './rules.ts';

const AT = '2027-02-14T09:12:00.000Z';
const CTX = { collectedFrom: '2027-01-10T00:00:00.000Z' };
const SUB = 'sub-abc-123';

const rec = (
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE',
  oldImage: Record<string, unknown> | undefined,
  newImage: Record<string, unknown> | undefined,
  extra: Record<string, unknown> = {},
): any => ({
  eventName,
  ...extra,
  dynamodb: {
    SequenceNumber: '1',
    ...(oldImage === undefined
      ? {}
      : { OldImage: marshall(oldImage, { removeUndefinedValues: true }) }),
    ...(newImage === undefined
      ? {}
      : { NewImage: marshall(newImage, { removeUndefinedValues: true }) }),
  },
});
const fx = (r: any) => effectOf(r as DynamoDBRecord, AT, CTX);
const incs = (r: any): string[] =>
  fx(r).increments.map(
    (i: Increment) => `${i.month ?? 'ALL'}/${i.name}#${i.dim}${i.delta === 1 ? '' : ` ${i.delta}`}`,
  );

const profile = (o: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  entityType: 'UserProfile',
  createdAt: '2027-02-01T08:00:00.000Z',
  ...o,
});
const activity = (lastSignInAt: string) => ({
  PK: `USER#${SUB}`,
  SK: 'ACTIVITY',
  entityType: 'UserActivity',
  lastSignInAt,
});
const pet = (o: Record<string, unknown> = {}) => ({
  PK: 'PET#p1',
  SK: 'META',
  entityType: 'Pet',
  ownerId: SUB,
  species: 'dog',
  createdAt: '2027-02-02T00:00:00.000Z',
  ...o,
});
const imp = (o: Record<string, unknown> = {}) => ({
  PK: 'IMPORT#i1',
  SK: 'META',
  entityType: 'Import',
  ownerId: SUB,
  status: 'draft',
  ...o,
});
const occ = (o: Record<string, unknown> = {}) => ({
  PK: 'PET#p1',
  SK: 'OCC#1',
  entityType: 'ReminderOccurrence',
  state: 'pending',
  dueDate: '2027-02-20',
  ...o,
});
const trip = (o: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: 'TRIP#t1',
  entityType: 'TravelPlan',
  ownerId: SUB,
  name: 'Spain',
  petIds: ['a', 'b'],
  destination: 'ES',
  version: 1,
  ...o,
});

describe('rules: users and activity', () => {
  it('[FR-206] UserProfile INSERT asks for the mVerifiedAt marker (counters follow the marker)', () => {
    const e = fx(rec('INSERT', undefined, profile()));
    expect(e.increments).toEqual([]);
    expect(e.markers).toEqual([
      {
        marker: 'verified',
        sub: SUB,
        createdAt: '2027-02-01T08:00:00.000Z',
        eventMonth: '2027-02',
      },
    ]);
  });

  it('[FR-206] [F-13] UserProfile REMOVE decrements the stock only when created after collectedFrom', () => {
    expect(incs(rec('REMOVE', profile(), undefined))).toEqual(['ALL/verifiedUsers#_ -1']);
    expect(
      incs(rec('REMOVE', profile({ createdAt: '2026-12-01T00:00:00.000Z' }), undefined)),
    ).toEqual([]);
  });

  it('[FR-206] a TTL or service REMOVE never counts', () => {
    const ttl = { userIdentity: { type: 'Service', principalId: 'dynamodb.amazonaws.com' } };
    expect(incs(rec('REMOVE', profile(), undefined, ttl))).toEqual([]);
    expect(incs(rec('REMOVE', pet(), undefined, ttl))).toEqual([]);
    expect(incs(rec('REMOVE', occ(), undefined, ttl))).toEqual([]);
    expect(incs(rec('MODIFY', imp(), imp({ status: 'failed' }), ttl))).toEqual([]);
  });

  it('[FR-206] [F-07] emailSuppressed counts when emailSuppressedAt changed, dimension = reason', () => {
    const prev = profile();
    expect(
      incs(
        rec('MODIFY', prev, profile({ emailSuppressedAt: AT, emailSuppressedReason: 'bounce' })),
      ),
    ).toEqual(['2027-02/emailSuppressed#bounce']);
    expect(
      incs(
        rec(
          'MODIFY',
          profile({
            emailSuppressedAt: '2027-02-01T00:00:00.000Z',
            emailSuppressedReason: 'bounce',
          }),
          profile({ emailSuppressedAt: AT, emailSuppressedReason: 'complaint' }),
        ),
      ),
    ).toEqual(['2027-02/emailSuppressed#complaint']);
    expect(
      incs(
        rec(
          'MODIFY',
          profile({ emailSuppressedAt: AT, emailSuppressedReason: 'bounce' }),
          profile({ emailSuppressedAt: AT, emailSuppressedReason: 'bounce', zone: 'x' }),
        ),
      ),
    ).toEqual([]);
    const bad = fx(
      rec('MODIFY', prev, profile({ emailSuppressedAt: AT, emailSuppressedReason: 'weird' })),
    );
    expect(bad.increments).toEqual([]);
    expect(bad.unknown).toHaveLength(1);
  });

  it('[FR-206] [F-01] mau: INSERT counts; MODIFY only when the UTC month of lastSignInAt changed', () => {
    const e = fx(rec('INSERT', undefined, activity('2027-02-14T09:00:00.000Z')));
    expect(e.increments).toEqual([{ name: 'mau', dim: '_', month: '2027-02', delta: 1 }]);
    expect(e.markers).toEqual([
      { marker: 'retained30', sub: SUB, lastSignInAt: '2027-02-14T09:00:00.000Z' },
    ]);
    const sameMonth = fx(
      rec('MODIFY', activity('2027-02-01T00:00:00.000Z'), activity('2027-02-14T09:00:00.000Z')),
    );
    expect(sameMonth.increments).toEqual([]);
    expect(sameMonth.markers).toHaveLength(1);
    expect(
      incs(
        rec('MODIFY', activity('2027-01-31T23:59:59.000Z'), activity('2027-02-14T09:00:00.000Z')),
      ),
    ).toEqual(['2027-02/mau#_']);
    expect(
      fx(rec('MODIFY', activity('2027-02-14T09:00:00.000Z'), activity('2027-02-14T09:00:00.000Z')))
        .markers,
    ).toEqual([]);
  });
});

describe('rules: pets', () => {
  it('[FR-206] Pet INSERT counts petsCreated and the stock and asks for the firstPet marker', () => {
    const e = fx(rec('INSERT', undefined, pet()));
    expect(incs(rec('INSERT', undefined, pet()))).toEqual([
      '2027-02/petsCreated#dog',
      'ALL/pets#dog',
    ]);
    expect(e.markers).toEqual([{ marker: 'firstPet', sub: SUB, eventAt: AT }]);
  });

  it('[FR-206] [NFR-021] a Pet with an unknown species is skipped and reported', () => {
    const e = fx(rec('INSERT', undefined, pet({ species: 'Rex the dog' })));
    expect(e.increments).toEqual([]);
    expect(e.unknown).toEqual(['petsCreated#invalid']);
    expect(JSON.stringify(e)).not.toContain('Rex');
  });

  it('[FR-206] Pet MODIFY is ignored', () => {
    expect(fx(rec('MODIFY', pet(), pet({ weightKg: 12 }))).increments).toEqual([]);
  });

  it('[FR-206] [F-13] Pet REMOVE decrements the stock only when created after collectedFrom', () => {
    expect(incs(rec('REMOVE', pet(), undefined))).toEqual(['ALL/pets#dog -1']);
    expect(incs(rec('REMOVE', pet({ createdAt: '2026-01-01T00:00:00.000Z' }), undefined))).toEqual(
      [],
    );
  });
});

describe('rules: imports', () => {
  it('[FR-206] [F-04] importsSubmitted when submittedAt appears', () => {
    expect(incs(rec('MODIFY', imp(), imp({ status: 'queued', submittedAt: AT })))).toEqual([
      '2027-02/importsSubmitted#_',
    ]);
    expect(
      incs(rec('MODIFY', imp({ submittedAt: AT }), imp({ submittedAt: AT, status: 'processing' }))),
    ).toEqual([]);
  });

  it('[FR-206] [F-04] a submit straight to failed counts submitted and failed', () => {
    expect(incs(rec('MODIFY', imp(), imp({ status: 'failed', submittedAt: AT })))).toEqual([
      '2027-02/importsSubmitted#_',
      '2027-02/importsFailed#_',
    ]);
  });

  it('[FR-206] [F-04] importsReady and the histogram on the first readyAt', () => {
    const base = {
      submittedAt: '2027-02-14T09:00:00.000Z',
      triggeredAt: '2027-02-14T09:00:05.000Z',
    };
    expect(
      incs(
        rec(
          'MODIFY',
          imp(base),
          imp({ ...base, status: 'ready_for_review', readyAt: '2027-02-14T09:01:20.000Z' }),
        ),
      ),
    ).toEqual(['2027-02/importsReady#_', '2027-02/importSeconds#le90']);
  });

  it('[FR-206] [F-04] a retry wait is not processing time: no histogram when triggeredAt is over 600 s after submittedAt', () => {
    const base = {
      submittedAt: '2027-02-14T09:00:00.000Z',
      triggeredAt: '2027-02-14T09:30:00.000Z',
    };
    expect(
      incs(
        rec(
          'MODIFY',
          imp(base),
          imp({ ...base, status: 'partially_completed', readyAt: '2027-02-14T09:31:00.000Z' }),
        ),
      ),
    ).toEqual(['2027-02/importsReady#_']);
  });

  it('[FR-206] [F-04] a retry keeps readyAt: the import counts once', () => {
    const ready = { submittedAt: AT, readyAt: AT, triggeredAt: AT };
    expect(
      incs(
        rec(
          'MODIFY',
          imp({ ...ready, status: 'ready_for_review' }),
          imp({ ...ready, status: 'processing' }),
        ),
      ),
    ).toEqual([]);
  });

  it('[FR-206] importsFailed on every transition to failed', () => {
    expect(incs(rec('MODIFY', imp({ status: 'processing' }), imp({ status: 'failed' })))).toEqual([
      '2027-02/importsFailed#_',
    ]);
    expect(
      incs(rec('MODIFY', imp({ status: 'failed' }), imp({ status: 'failed', note: 1 }))),
    ).toEqual([]);
  });

  it('[FR-206] importsConfirmed from confirming and the importMonth marker (G2)', () => {
    const e = fx(rec('MODIFY', imp({ status: 'confirming' }), imp({ status: 'confirmed' })));
    expect(e.increments).toEqual([
      { name: 'importsConfirmed', dim: '_', month: '2027-02', delta: 1 },
    ]);
    expect(e.markers).toEqual([{ marker: 'importMonth', sub: SUB, month: '2027-02' }]);
    expect(
      fx(rec('MODIFY', imp({ status: 'processing' }), imp({ status: 'confirmed' }))).increments,
    ).toEqual([]);
  });

  it('[FR-206] Import INSERT and REMOVE are ignored', () => {
    expect(fx(rec('INSERT', undefined, imp({ status: 'failed' }))).increments).toEqual([]);
    expect(fx(rec('REMOVE', imp({ status: 'failed' }), undefined)).increments).toEqual([]);
  });
});

describe('rules: proposals', () => {
  const p = (o: Record<string, unknown> = {}) => ({
    PK: 'IMPORT#i1',
    SK: 'PROP#1',
    entityType: 'ExtractionProposal',
    confirmState: 'pending',
    decision: 'accepted',
    fields: { date: { status: 'found' }, vet: { status: 'found' }, note: { status: 'missing' } },
    edited: { vet: 'x', note: 'y', other: 'z' },
    ...o,
  });

  it('[FR-206] [F-05] fieldsFound and fieldsEdited count found fields of an accepted proposal done', () => {
    expect(incs(rec('MODIFY', p(), p({ confirmState: 'done' })))).toEqual([
      '2027-02/fieldsFound#_ 2',
      '2027-02/fieldsEdited#_',
    ]);
  });

  it('[FR-206] [F-05] skipped units, rejected proposals and repeated done count nothing', () => {
    expect(
      incs(rec('MODIFY', p(), p({ confirmState: 'done', skippedReason: 'duplicate_skipped' }))),
    ).toEqual([]);
    expect(incs(rec('MODIFY', p(), p({ confirmState: 'done', decision: 'rejected' })))).toEqual([]);
    expect(incs(rec('MODIFY', p({ confirmState: 'done' }), p({ confirmState: 'done' })))).toEqual(
      [],
    );
    expect(incs(rec('MODIFY', p(), p({ confirmState: 'pending', version: 2 })))).toEqual([]);
  });
});

describe('rules: notifications and email', () => {
  const ne = (o: Record<string, unknown> = {}) => ({
    PK: `USER#${SUB}`,
    SK: 'NE#1',
    entityType: 'NotificationEntry',
    status: 'pending',
    kind: 'reminder',
    ...o,
  });

  it('[FR-206] [F-06] remindersSent per channel whose outcome is exactly sent', () => {
    expect(
      incs(
        rec(
          'MODIFY',
          ne(),
          ne({ status: 'sent', outcomes: { inapp: 'sent', email: 'skipped:SUPPRESSED' } }),
        ),
      ),
    ).toEqual(['2027-02/remindersSent#inapp']);
    expect(
      incs(rec('MODIFY', ne(), ne({ status: 'sent', outcomes: { inapp: 'sent', email: 'sent' } }))),
    ).toEqual(['2027-02/remindersSent#inapp', '2027-02/remindersSent#email']);
  });

  it('[FR-206] [F-06] digest and trip_change entries, and repeated sent, are not counted', () => {
    const sent = { status: 'sent', outcomes: { inapp: 'sent' } };
    expect(incs(rec('MODIFY', ne({ kind: 'digest' }), ne({ kind: 'digest', ...sent })))).toEqual(
      [],
    );
    expect(
      incs(rec('MODIFY', ne({ kind: 'trip_change' }), ne({ kind: 'trip_change', ...sent }))),
    ).toEqual([]);
    expect(incs(rec('MODIFY', ne({ status: 'sent' }), ne(sent)))).toEqual([]);
    expect(incs(rec('INSERT', undefined, ne(sent)))).toEqual([]);
  });

  it('[FR-206] [F-06] emailsSent on SentMarker state to sent only', () => {
    const m = (state: string) => ({
      PK: `USER#${SUB}`,
      SK: 'SENT#x',
      entityType: 'SentMarker',
      state,
    });
    expect(incs(rec('MODIFY', m('sending'), m('sent')))).toEqual(['2027-02/emailsSent#_']);
    expect(incs(rec('MODIFY', m('sent'), m('sent')))).toEqual([]);
    expect(incs(rec('MODIFY', m('sending'), m('failed')))).toEqual([]);
    expect(incs(rec('INSERT', undefined, m('sending')))).toEqual([]);
  });
});

describe('rules: requests, records, trips', () => {
  it('[FR-206] exportRequests and deletionRequests on INSERT only', () => {
    expect(
      incs(
        rec('INSERT', undefined, { PK: `USER#${SUB}`, SK: 'EXPORT#1', entityType: 'DataExport' }),
      ),
    ).toEqual(['2027-02/exportRequests#_']);
    expect(
      incs(
        rec('INSERT', undefined, { PK: `USER#${SUB}`, SK: 'X', entityType: 'DeletionEvidence' }),
      ),
    ).toEqual(['2027-02/deletionRequests#_']);
    expect(
      incs(
        rec(
          'MODIFY',
          { PK: 'a', entityType: 'DataExport' },
          { PK: 'a', entityType: 'DataExport', s: 1 },
        ),
      ),
    ).toEqual([]);
  });

  it('[FR-206] g7Unconfirmed on an ai-import record without confirmedBy', () => {
    const hr = (attrs: Record<string, unknown>) => ({
      PK: 'PET#p1',
      SK: 'REC#1',
      entityType: 'HealthRecord',
      ...attrs,
    });
    const real = importOriginAttributes({
      importId: 'imp1',
      confirmedAt: AT,
      confirmedBy: SUB,
    });
    // Real stored shape: origin is a string, confirmedBy is top level.
    expect(real.origin).toBe('ai-import');
    const { confirmedBy: _dropped, ...unconfirmed } = real;
    expect(incs(rec('INSERT', undefined, hr(unconfirmed)))).toEqual(['2027-02/g7Unconfirmed#_']);
    expect(incs(rec('INSERT', undefined, hr(real)))).toEqual([]);
    expect(incs(rec('INSERT', undefined, hr({ origin: 'manual' })))).toEqual([]);
  });

  it('[FR-206] [F-08] TravelPlan INSERT counts and asks for the firstTrip marker when owner matches the partition', () => {
    const e = fx(rec('INSERT', undefined, trip()));
    expect(incs(rec('INSERT', undefined, trip()))).toEqual(['2027-02/travelChecks#trip']);
    expect(e.markers).toEqual([{ marker: 'firstTrip', sub: SUB, eventAt: AT }]);
    expect(fx(rec('INSERT', undefined, trip({ ownerId: 'other' }))).markers).toEqual([]);
  });

  it('[FR-206] [F-08] TravelPlan MODIFY counts user edits only', () => {
    expect(incs(rec('MODIFY', trip(), trip({ name: 'Italy', version: 2 })))).toEqual([
      '2027-02/travelChecks#trip',
    ]);
    expect(
      incs(rec('MODIFY', trip(), trip({ latest: { r: 1 }, version: 2, updatedAt: AT }))),
    ).toEqual([]);
    expect(incs(rec('MODIFY', trip(), trip({ name: 'Italy' })))).toEqual([]);
  });

  it('[FR-206] [F-08] a petIds strict subset alone (pet purge unit) is not a user edit, a mixed change is', () => {
    expect(isTripUserEdit(trip(), trip({ petIds: ['a'], version: 2 }))).toBe(false);
    expect(isTripUserEdit(trip(), trip({ petIds: ['a'], name: 'X', version: 2 }))).toBe(true);
    expect(isTripUserEdit(trip(), trip({ petIds: ['a', 'c'], version: 2 }))).toBe(true);
    expect(isTripUserEdit(trip(), trip({ petIds: ['a', 'b', 'c'], version: 2 }))).toBe(true);
  });
});

describe('rules: reminder occurrences (G4, F-09)', () => {
  it('[FR-206] INSERT pending adds g4Due in the due month', () => {
    expect(incs(rec('INSERT', undefined, occ({ dueDate: '2027-03-05' })))).toEqual([
      '2027-03/g4Due#2027-03',
    ]);
  });

  it('[FR-206] INSERT of a closed occurrence adds due and, within 7 days, resolved7', () => {
    expect(
      incs(rec('INSERT', undefined, occ({ state: 'done', completedOn: '2027-02-24' }))),
    ).toEqual(['2027-02/g4Due#2027-02', '2027-02/g4Resolved7#2027-02']);
    expect(
      incs(
        rec('INSERT', undefined, occ({ state: 'skipped', closedAt: '2027-02-28T10:00:00.000Z' })),
      ),
    ).toEqual(['2027-02/g4Due#2027-02']);
    expect(incs(rec('INSERT', undefined, occ({ state: 'cancelled' })))).toEqual([]);
  });

  it('[FR-206] MODIFY pending to done within 7 days adds resolved7 (late does not)', () => {
    expect(incs(rec('MODIFY', occ(), occ({ state: 'done', completedOn: '2027-02-27' })))).toEqual([
      '2027-02/g4Resolved7#2027-02',
    ]);
    expect(incs(rec('MODIFY', occ(), occ({ state: 'done', completedOn: '2027-02-28' })))).toEqual(
      [],
    );
    expect(
      incs(rec('MODIFY', occ(), occ({ state: 'skipped', closedAt: '2027-02-21T23:00:00.000Z' }))),
    ).toEqual(['2027-02/g4Resolved7#2027-02']);
  });

  it('[FR-206] MODIFY pending to cancelled removes one due; a due-month move is -1 old, +1 new', () => {
    expect(incs(rec('MODIFY', occ(), occ({ state: 'cancelled' })))).toEqual([
      '2027-02/g4Due#2027-02 -1',
    ]);
    expect(incs(rec('MODIFY', occ(), occ({ dueDate: '2027-03-02' })))).toEqual([
      '2027-02/g4Due#2027-02 -1',
      '2027-03/g4Due#2027-03',
    ]);
    expect(incs(rec('MODIFY', occ(), occ({ dueDate: '2027-02-25' })))).toEqual([]);
  });

  it('[FR-206] REMOVE of a pending occurrence (purge) removes one due; a closed one is ignored', () => {
    expect(incs(rec('REMOVE', occ(), undefined))).toEqual(['2027-02/g4Due#2027-02 -1']);
    expect(incs(rec('REMOVE', occ({ state: 'done' }), undefined))).toEqual([]);
  });

  it('[FR-206] MODIFY from a closed state is ignored (no double count)', () => {
    expect(incs(rec('MODIFY', occ({ state: 'done' }), occ({ state: 'done', note: 1 })))).toEqual(
      [],
    );
  });
});

describe('rules: catalogue guard and invariants', () => {
  it('[NFR-021] incrementKey refuses unknown metrics, bad dimensions, wrong scope and bad months', () => {
    expect(incrementKey({ name: 'nope', dim: '_', month: '2027-02', delta: 1 })).toBeUndefined();
    expect(
      incrementKey({ name: 'petsCreated', dim: 'hamster', month: '2027-02', delta: 1 }),
    ).toBeUndefined();
    expect(incrementKey({ name: 'pets', dim: 'dog', month: '2027-02', delta: 1 })).toBeUndefined();
    expect(incrementKey({ name: 'signups', dim: '_', delta: 1 })).toBeUndefined();
    expect(incrementKey({ name: 'signups', dim: '_', month: '2027-13', delta: 1 })).toBeUndefined();
    expect(incrementKey({ name: 'pets', dim: 'dog', delta: 1 })).toEqual({
      PK: 'METRICS#ALL',
      SK: 'pets#dog',
    });
    expect(
      incrementKey({ name: 'g1Activated', dim: '2027-01', month: '2027-01', delta: 1 }),
    ).toEqual({
      PK: 'METRICS#2027-01',
      SK: 'g1Activated#2027-01',
    });
  });

  it('[NFR-021] no id, email or text ever reaches a key of any effect', () => {
    const records = [
      rec('INSERT', undefined, pet({ species: 'dog', name: 'Rex', email: 'a@b.c' })),
      rec('MODIFY', imp(), imp({ status: 'failed', note: 'secret text' })),
      rec(
        'MODIFY',
        profile(),
        profile({ emailSuppressedAt: AT, emailSuppressedReason: 'bounce', email: 'a@b.c' }),
      ),
      rec('INSERT', undefined, occ({ note: 'Rex vaccination' })),
      rec('INSERT', undefined, trip()),
    ];
    for (const r of records) {
      for (const inc of fx(r).increments) {
        const key = incrementKey(inc)!;
        expect(`${key.PK}|${key.SK}`).toMatch(
          /^METRICS#(ALL|\d{4}-\d{2})\|[A-Za-z0-9]+#(_|[a-z0-9-]+)$/,
        );
      }
    }
  });

  it('[FR-206] unknown entity types, missing event names and unreadable records give an empty effect', () => {
    expect(fx(rec('INSERT', undefined, { PK: 'X', entityType: 'Something' })).increments).toEqual(
      [],
    );
    expect(fx({ dynamodb: {} } as any)).toEqual({ increments: [], markers: [], unknown: [] });
    expect(fx(rec('INSERT', undefined, { PK: 'X' })).increments).toEqual([]);
  });
});
