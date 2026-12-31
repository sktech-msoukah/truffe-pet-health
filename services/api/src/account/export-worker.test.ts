// Tests of the export worker [US-010] [FR-020] [FR-021] [NFR-019] [NFR-029].
import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ExportArchiveSchema } from '@truffe-pet-health/shared/account/export-archive';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { logger } from '../platform/logger.ts';
import { resetDocClient } from '../platform/ddb.ts';
import {
  ExportWorkerEventSchema,
  handler,
  runExport,
  stripInternal,
  type ZipWriter,
} from './export-worker.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const SUB = '0b5e1c2d-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const PET = '01JFA2B3C4D5E6F7G8H9J0K1N3';
const EXPORT_ID = '01JFA2B3C4D5E6F7G8H9J0K1M2';
const EMAIL = 'claire.private@example.com';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const event = { sub: SUB, exportId: EXPORT_ID };

const profile = {
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  entityType: 'UserProfile',
  status: 'active',
  language: 'en',
  displayName: 'Claire',
  timeZone: 'Europe/Dublin',
  mfaEnabled: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  version: 4,
};
const consent = {
  PK: `USER#${SUB}`,
  SK: 'CONSENT#terms#2026-01-01T00:00:00.000Z',
  entityType: 'ConsentRecord',
  seq: 1,
  versionLabel: '1',
  lang: 'fr',
  source: 'sign-up',
  acceptedAt: '2026-01-01T00:00:00.000Z',
};
const notification = {
  PK: `USER#${SUB}`,
  SK: 'NOTIF#01JFA2B3C4D5E6F7G8H9J0K1P9',
  entityType: 'Notification',
  type: 'welcome',
  expiresAt: 1800000000,
  version: 1,
};
const pet = {
  PK: `PET#${PET}`,
  SK: 'PROFILE',
  entityType: 'Pet',
  name: 'Truffe',
  GSI1PK: `USER#${SUB}`,
  GSI1SK: 'PET#active#x',
  version: 2,
};
const weight = {
  PK: `PET#${PET}`,
  SK: 'WEIGHT#2026-01-01',
  entityType: 'WeightEntry',
  kg: 4.2,
  LSI1SK: 'x',
};

interface Collected {
  entries: Map<string, Buffer>;
  target?: { bucket: string; key: string };
}
const collectingWriter =
  (collected: Collected, size = 1234): ZipWriter =>
  async (target, entries) => {
    collected.target = target;
    for await (const entry of entries) {
      const chunks: Buffer[] = [];
      if (Buffer.isBuffer(entry.data)) chunks.push(entry.data);
      else for await (const c of entry.data) chunks.push(Buffer.from(c as Buffer));
      collected.entries.set(entry.name, Buffer.concat(chunks));
    }
    return { sizeBytes: size };
  };

const send = vi.fn().mockResolvedValue('sent');
const baseDeps = (zipWriter: ZipWriter) => ({
  now: () => NOW,
  sleep: () => Promise.resolve(),
  zipWriter,
  mailer: { send },
  userPoolId: () => 'eu-west-1_Pool',
  appBaseUrl: () => 'https://app.example.org',
});

const pending = { status: 'pending' };
const wire = (
  opts: {
    profile?: Record<string, unknown> | undefined;
    job?: Record<string, unknown> | undefined;
  } = {},
) => {
  ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
    if (input.Key.SK === 'PROFILE') return { Item: 'profile' in opts ? opts.profile : profile };
    return { Item: 'job' in opts ? opts.job : pending };
  });
  ddb
    .on(QueryCommand)
    .callsFake(
      (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
        if (input.IndexName === 'GSI1')
          return { Items: [{ PK: `PET#${PET}` }, { PK: `PET#${PET}` }] };
        return input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
          ? { Items: [pet, weight] }
          : { Items: [profile, consent, notification] };
      },
    );
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  ddb.on(TransactWriteCommand).resolves({});
  cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [{ Name: 'email', Value: EMAIL }] });
};

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockClear();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
});

describe('export worker', () => {
  it('[FR-020] validates the event', () => {
    expect(
      ExportWorkerEventSchema.safeParse({ sub: 'not-a-guid', exportId: EXPORT_ID }).success,
    ).toBe(false);
    expect(ExportWorkerEventSchema.safeParse({ sub: SUB, exportId: 'x' }).success).toBe(false);
    expect(ExportWorkerEventSchema.safeParse({ ...event, extra: 1 }).success).toBe(false);
  });

  it('[FR-020] [NFR-019] builds a schema-valid archive with stripped internal keys, then marks the export ready', async () => {
    wire();
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');

    expect(c.target).toEqual({ bucket: 'exports', key: `exports/${SUB}/${EXPORT_ID}.zip` });
    expect([...c.entries.keys()]).toEqual(['README.txt', 'data.json']);
    const readme = c.entries.get('README.txt')!.toString();
    expect(readme).toContain('FR');
    expect(readme).toContain('EN');
    const data = ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));
    expect(data.account).toMatchObject({
      userId: SUB,
      email: EMAIL,
      status: 'active',
      mfaEnabled: false,
    });
    expect(data.preferences).toMatchObject({ displayName: 'Claire', timeZone: 'Europe/Dublin' });
    expect(data.consents).toEqual([
      {
        docType: 'terms',
        seq: 1,
        versionLabel: '1',
        lang: 'fr',
        source: 'sign-up',
        acceptedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(data.entities.Pet).toEqual([{ name: 'Truffe' }]);
    expect(data.entities.WeightEntry).toEqual([{ kg: 4.2 }]);
    expect(data.entities.Notification).toEqual([{ type: 'welcome' }]);
    expect(data.entities.HealthRecord).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/GSI1|LSI1|"PK"|"SK"/);
  });

  it('[US-008] [FR-017] the export-ready email is still sent when the user turned email reminders off', async () => {
    wire({
      profile: {
        ...profile,
        notify: { emailReminders: false, sendTime: '07:30', defaultLeadDays: [7, 0] },
      },
    });
    expect(await runExport(event, baseDeps(collectingWriter({ entries: new Map() })))).toBe(
      'ready',
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: EMAIL, template: 'exportReady', lang: 'en' }),
    );
  });

  it('[FR-021] sets ready, PROFILE.exportReady, the Notification item, the email and the audit', async () => {
    wire();
    await runExport(event, baseDeps(collectingWriter({ entries: new Map() }, 777)));

    const updates = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    const ready = updates.find((u) => String(u.UpdateExpression).includes('readyAt'))!;
    expect(ready.ConditionExpression).toBe('#status = :pending');
    expect(ready.UpdateExpression).toContain('REMOVE #g1, #g2');
    expect(ready.ExpressionAttributeNames).toMatchObject({ '#g1': 'GSI2PK', '#g2': 'GSI2SK' });
    expect(ready.ExpressionAttributeValues).toMatchObject({
      ':ready': 'ready',
      ':until': '2026-12-29T10:00:00.000Z',
      ':size': 777,
    });
    const exportReady = updates.find((u) => u.UpdateExpression === 'SET exportReady = :ready')!;
    expect(exportReady.ExpressionAttributeValues?.[':ready']).toEqual({
      exportId: EXPORT_ID,
      availableUntil: '2026-12-29T10:00:00.000Z',
    });
    const puts = ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.Put!.Item).toMatchObject({
      type: 'export_ready',
      channel: 'inapp',
      read: false,
      titleKey: 'notifications.export.ready',
      params: { exportId: EXPORT_ID },
      link: `/app/settings/privacy?export=${EXPORT_ID}`,
      createdAt: expect.any(String) as string,
    });
    expect(tx[0]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(String(tx[0]!.Put!.Item!.SK)).toMatch(/^NOTIF#[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(tx[1]!.Update!.UpdateExpression).toContain('ADD #un :one');
    expect(puts).toContainEqual(
      expect.objectContaining({
        action: 'account.export.ready',
        targetId: EXPORT_ID,
        actorId: SUB,
      }),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: EMAIL,
        template: 'exportReady',
        lang: 'en',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- asymmetric matcher
        params: expect.objectContaining<Record<string, unknown>>({
          // FR-019: the date is shown in the profile zone (Europe/Dublin, UTC+0 in winter) and language, not as UTC
          date: '29 Dec 2026 10:00',
          url: `https://app.example.org/app/settings/privacy?export=${EXPORT_ID}`,
        }),
      }),
    );
  });

  it('[US-010] an empty account still yields a valid archive (empty arrays)', async () => {
    wire();
    ddb
      .on(QueryCommand)
      .callsFake((input: { IndexName?: string }) =>
        input.IndexName === 'GSI1' ? { Items: [] } : { Items: [profile] },
      );
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const data = ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));
    expect(data.consents).toEqual([]);
    expect(data.entities.Pet).toEqual([]);
    expect(data.files).toEqual([]);
  });

  it('[FR-020] [NFR-019] adds registered files with their SHA-256', async () => {
    wire();
    const bytes = Buffer.from('passport-bytes');
    const files = await import('@truffe-pet-health/shared/model/keys');
    const original = files.DATA_REGISTRY.Pet;
    files.DATA_REGISTRY.Pet = {
      ...original,
      files: {
        bucket: 'documents',
        keyAttribute: 'photoKey',
        archivePath: (i) => `files/Pet/${String(i.name)}/photo.jpg`,
      },
    };
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) =>
          input.IndexName === 'GSI1'
            ? { Items: [{ PK: `PET#${PET}` }] }
            : input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
              ? { Items: [{ ...pet, photoKey: `photos/${SUB}/p.jpg` }] }
              : { Items: [profile] },
      );
    const openFile = vi.fn().mockResolvedValue(Readable.from([bytes]));
    const c: Collected = { entries: new Map() };
    try {
      await runExport(event, { ...baseDeps(collectingWriter(c)), openFile });
    } finally {
      files.DATA_REGISTRY.Pet = original;
    }
    expect(openFile).toHaveBeenCalledWith('documents', `photos/${SUB}/p.jpg`);
    expect(c.entries.get('files/Pet/Truffe/photo.jpg')).toEqual(bytes);
    const data = ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));
    expect(data.files).toEqual([
      {
        entityType: 'Pet',
        id: PET,
        path: 'files/Pet/Truffe/photo.jpg',
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ]);
    expect(data.entities.Pet?.[0]).not.toHaveProperty('s3Key');
  });

  it('[FR-055] [NFR-020] 003: skips deleting pets, copies the photo to files/Pet/<petId>/photo.webp and strips photoKey', async () => {
    wire();
    const OTHER = '01JFA2B3C4D5E6F7G8H9J0K1N4';
    const bytes = Buffer.from('webp-bytes');
    const photoKey = `photos/${SUB}/${PET}/01JFA0P6M3Q8R2S4T6V8W0X2Y4/source.webp`;
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
          if (input.IndexName === 'GSI1')
            return { Items: [{ PK: `PET#${PET}` }, { PK: `PET#${OTHER}` }] };
          const partition = input.ExpressionAttributeValues[':pk']!;
          if (partition === `PET#${PET}`)
            return {
              Items: [
                { ...pet, SK: 'META', status: 'active', photoKey, photoId: 'p1' },
                { ...weight, PK: partition },
                { PK: partition, SK: 'PHOTOUP#x', entityType: 'PetPhotoUpload' },
              ],
            };
          if (partition === `PET#${OTHER}`)
            return {
              Items: [
                { ...pet, PK: partition, SK: 'META', status: 'deleting', photoKey },
                { ...weight, PK: partition, SK: 'WEIGHT#2026-02-02' },
              ],
            };
          return { Items: [profile] };
        },
      );
    const openFile = vi.fn().mockResolvedValue(Readable.from([bytes]));
    const c: Collected = { entries: new Map() };
    await runExport(event, { ...baseDeps(collectingWriter(c)), openFile });
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith('documents', photoKey);
    expect(c.entries.get(`files/Pet/${PET}/photo.webp`)).toEqual(bytes);
    const data = ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));
    expect(data.entities.Pet).toHaveLength(1);
    expect(data.entities.Pet?.[0]).not.toHaveProperty('photoKey');
    expect(data.entities.Pet?.[0]).toMatchObject({ photoId: 'p1' });
    expect(data.entities.WeightEntry).toHaveLength(1);
    expect(data.entities).not.toHaveProperty('PetPhotoUpload');
    expect(data.files).toMatchObject([{ entityType: 'Pet', id: PET }]);
  });

  it('[FR-205] [NFR-019] 009: RULES# global items are never queried or exported; a rules_stale notification of the user is exported as a Notification', async () => {
    wire();
    const rulesStale = {
      PK: `USER#${SUB}`,
      SK: 'NOTIF#01JFA2B3C4D5E6F7G8H9J0K1R1',
      entityType: 'Notification',
      type: 'rules_stale',
      expiresAt: 1800000000,
      version: 1,
    };
    ddb
      .on(QueryCommand)
      .callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
        const pk = input.ExpressionAttributeValues[':pk']!;
        return pk === `USER#${SUB}` ? { Items: [profile, rulesStale] } : { Items: [] };
      });
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const queried = ddb.commandCalls(QueryCommand).map((call) => {
      const values = call.args[0].input.ExpressionAttributeValues as Record<string, string>;
      return values[':pk'];
    });
    expect(queried.some((pk) => pk?.startsWith('RULES#'))).toBe(false);
    const raw = c.entries.get('data.json')!.toString();
    expect(raw).not.toMatch(/RULES#|RulesCatalog|RulesVersion|RulesVerification|ReferenceCaseRun/);
    const data = ExportArchiveSchema.parse(JSON.parse(raw));
    expect(data.entities.Notification).toEqual([{ type: 'rules_stale' }]);
  });

  it('[CL-26] [NFR-019] 010: TravelPlan and CheckResult are exported with the user partition; PetTripLink is never read or exported', async () => {
    wire();
    const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1L2';
    const travelPlan = {
      PK: `USER#${SUB}`,
      SK: `TRIP#${TRIP}`,
      entityType: 'TravelPlan',
      name: 'Alps',
      version: 1,
    };
    const checkResult = {
      PK: `USER#${SUB}`,
      SK: `TRIP#${TRIP}#RES#2026-11-28T08:00:00.000Z`,
      entityType: 'CheckResult',
      resultHash: 'abc',
      version: 1,
    };
    const petTripLink = {
      PK: `PET#${PET}`,
      SK: `TRIPREF#2027-01-05#${TRIP}`,
      entityType: 'PetTripLink',
      version: 1,
    };
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
          if (input.IndexName === 'GSI1') return { Items: [{ PK: `PET#${PET}` }] };
          const pkValue = input.ExpressionAttributeValues[':pk']!;
          if (pkValue === `USER#${SUB}`)
            return { Items: [profile, consent, notification, travelPlan, checkResult] };
          if (pkValue === `PET#${PET}`) return { Items: [pet, weight, petTripLink] };
          return { Items: [] };
        },
      );
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const raw = c.entries.get('data.json')!.toString();
    expect(raw).not.toContain('PetTripLink');
    expect(raw).not.toContain('TRIPREF#');
    const data = ExportArchiveSchema.parse(JSON.parse(raw));
    expect(data.entities.TravelPlan).toHaveLength(1);
    expect(data.entities.CheckResult).toHaveLength(1);
    expect(data.entities).not.toHaveProperty('PetTripLink');
  });

  it('[FR-024] [FR-099] [NFR-020] 004: exports series, occurrences, notifications and the calendar filter; never notification entries or sent markers', async () => {
    wire();
    const series = {
      PK: `PET#${PET}`,
      SK: 'RSER#01JFA2B3C4D5E6F7G8H9J0K1S1',
      entityType: 'ReminderSeries',
      title: 'Rabies booster',
      GSI1PK: `USER#${SUB}`,
      GSI1SK: 'RSER#x',
    };
    const occurrence = {
      PK: `PET#${PET}`,
      SK: 'OCC#01JFA2B3C4D5E6F7G8H9J0K1S1#00000001',
      entityType: 'ReminderOccurrence',
      state: 'pending',
      dueLocal: '2027-01-10T09:00',
      LSI1SK: 'x',
    };
    const calendarFilter = {
      PK: `USER#${SUB}`,
      SK: 'CALFILTER',
      entityType: 'CalendarFilter',
      petIds: [PET],
    };
    const entry = {
      PK: `USER#${SUB}`,
      SK: `NE#${PET}#01JFA2B3C4D5E6F7G8H9J0K1S1#00000001#7`,
      entityType: 'NotificationEntry',
      GSI2PK: 'SLOT#x#1',
      GSI2SK: 'x',
      sendAtUtc: '2027-01-03T08:00:00Z',
    };
    const marker = {
      PK: `USER#${SUB}`,
      SK: 'SENT#202701030800#email',
      entityType: 'SentMarker',
    };
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
          if (input.IndexName === 'GSI1') return { Items: [{ PK: `PET#${PET}` }] };
          return input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
            ? { Items: [{ ...pet, SK: 'META', status: 'active' }, series, occurrence] }
            : { Items: [profile, notification, calendarFilter, entry, marker] };
        },
      );
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const raw = c.entries.get('data.json')!.toString();
    const data = ExportArchiveSchema.parse(JSON.parse(raw));
    expect(data.entities.ReminderSeries).toEqual([{ title: 'Rabies booster' }]);
    expect(data.entities.ReminderOccurrence).toEqual([
      { state: 'pending', dueLocal: '2027-01-10T09:00' },
    ]);
    expect(data.entities.Notification).toEqual([{ type: 'welcome' }]);
    expect(data.entities.CalendarFilter).toEqual([{ petIds: [PET] }]);
    expect(data.entities).not.toHaveProperty('NotificationEntry');
    expect(data.entities).not.toHaveProperty('SentMarker');
    expect(raw).not.toMatch(/sendAtUtc|SENT#|NE#|GSI2|SLOT#/);
  });

  it('[FR-024] [NFR-019] [CR-01] [DM-2] materialisedSeqs is not exported and DynamoDB sets are written as sorted arrays, not {}', async () => {
    wire();
    const series = {
      PK: `PET#${PET}`,
      SK: 'RSER#01JFA2B3C4D5E6F7G8H9J0K1S1',
      entityType: 'ReminderSeries',
      title: 'Rabies booster',
      channels: new Set(['inapp', 'email']),
      materialisedSeqs: new Set([12, 3, 4]),
    };
    const occurrence = {
      PK: `PET#${PET}`,
      SK: 'OCC#01JFA2B3C4D5E6F7G8H9J0K1S1#00000003',
      entityType: 'ReminderOccurrence',
      state: 'pending',
      overrides: new Set(['title', 'dueDate']),
    };
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
          if (input.IndexName === 'GSI1') return { Items: [{ PK: `PET#${PET}` }] };
          return input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
            ? { Items: [{ ...pet, SK: 'META', status: 'active' }, series, occurrence] }
            : { Items: [profile] };
        },
      );
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const raw = c.entries.get('data.json')!.toString();
    const data = ExportArchiveSchema.parse(JSON.parse(raw));
    expect(raw).not.toContain('materialisedSeqs');
    expect(data.entities.ReminderSeries).toEqual([
      { title: 'Rabies booster', channels: ['email', 'inapp'] },
    ]);
    expect(data.entities.ReminderOccurrence).toEqual([
      { state: 'pending', overrides: ['dueDate', 'title'] },
    ]);
  });

  it('[FR-024] [NFR-019] [NFR-020] 005: exports every record category, dose and appointment series and occurrences; drops searchText and index keys', async () => {
    wire();
    const REC = (n: number, category: string, extra: Record<string, unknown>) => ({
      PK: `PET#${PET}`,
      SK: `REC#01JFA2B3C4D5E6F7G8H9J0K1R${String(n)}`,
      entityType: 'HealthRecord',
      category,
      date: '2026-12-01',
      searchText: `secret normalised ${category}`,
      LSI1SK: `REC#2026-12-01#R${String(n)}`,
      LSI2SK: `REC#${category}#2026-12-01#R${String(n)}`,
      GSI1PK: `USER#${SUB}`,
      GSI1SK: `REC#x${String(n)}`,
      version: 3,
      ...extra,
    });
    const records = [
      REC(1, 'vaccination', { product: 'Nobivac' }),
      REC(2, 'antiparasitic', { product: 'Frontline', reminderSeriesId: 'S1' }),
      REC(3, 'medication', {
        product: 'Amoxicilline',
        dosageText: '1 comprimé matin et soir',
        doseSeriesId: 'DS1',
        courseStart: '2026-12-20',
        courseEnd: '2026-12-31',
      }),
      REC(4, 'visit', { status: 'planned', vetName: 'Dr Martin', reminderSeriesId: 'AS1' }),
      REC(5, 'condition', { status: 'active', title: 'Allergie' }),
    ];
    const doseSeries = {
      PK: `PET#${PET}`,
      SK: 'RSER#DS1',
      entityType: 'ReminderSeries',
      kind: 'dose',
      managedBy: 'record',
      title: 'Amoxicilline',
      dosageText: '1 comprimé matin et soir',
      doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
      courseStart: '2026-12-20',
      courseEnd: '2026-12-31',
      materialisedSeqs: new Set([1, 2]),
      GSI1PK: `USER#${SUB}`,
      GSI1SK: 'RSER#x',
    };
    const apptSeries = {
      PK: `PET#${PET}`,
      SK: 'RSER#AS1',
      entityType: 'ReminderSeries',
      kind: 'appointment',
      managedBy: 'record',
      title: 'Bilan annuel',
    };
    const doseOcc = {
      PK: `PET#${PET}`,
      SK: 'OCC#DS1#00000001',
      entityType: 'ReminderOccurrence',
      state: 'completed',
      dueDate: '2026-12-20',
      dueTime: '08:00',
      completedAt: '2026-12-20T08:05:00.000Z',
      LSI1SK: 'x',
    };
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
          if (input.IndexName === 'GSI1') return { Items: [{ PK: `PET#${PET}` }] };
          return input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
            ? {
                Items: [
                  { ...pet, SK: 'META', status: 'active' },
                  ...records,
                  doseSeries,
                  apptSeries,
                  doseOcc,
                ],
              }
            : { Items: [profile] };
        },
      );
    const c: Collected = { entries: new Map() };
    expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
    const raw = c.entries.get('data.json')!.toString();
    const data = ExportArchiveSchema.parse(JSON.parse(raw));
    const exported = data.entities.HealthRecord!;
    expect(exported.map((r) => r.category)).toEqual([
      'vaccination',
      'antiparasitic',
      'medication',
      'visit',
      'condition',
    ]);
    expect(exported[2]).toMatchObject({
      dosageText: '1 comprimé matin et soir',
      courseStart: '2026-12-20',
      courseEnd: '2026-12-31',
      doseSeriesId: 'DS1',
    });
    expect(data.entities.ReminderSeries).toEqual([
      {
        kind: 'dose',
        managedBy: 'record',
        title: 'Amoxicilline',
        dosageText: '1 comprimé matin et soir',
        doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
        courseStart: '2026-12-20',
        courseEnd: '2026-12-31',
      },
      { kind: 'appointment', managedBy: 'record', title: 'Bilan annuel' },
    ]);
    expect(data.entities.ReminderOccurrence).toEqual([
      {
        state: 'completed',
        dueDate: '2026-12-20',
        dueTime: '08:00',
        completedAt: '2026-12-20T08:05:00.000Z',
      },
    ]);
    expect(raw).not.toMatch(/searchText|secret normalised|LSI|GSI|materialisedSeqs|"version"/);
  });

  describe('006: documents, vet contacts and links [FR-020] [FR-024] [FR-055] [NFR-019] [NFR-020]', () => {
    const DOC = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
    const DOC_PENDING = '3H4J5K6M7N8P9Q0R1S2T3V4W6Y';
    const DOC_REJECTED = '3H4J5K6M7N8P9Q0R1S2T3V4W7Z';
    const CONTACT = '01JFA2B3C4D5E6F7G8H9J0K1V1';
    const REC = '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z';
    const vaultKey = `vault/${SUB}/${DOC}/original`;
    const available = {
      PK: `USER#${SUB}`,
      SK: `DOC#${DOC}`,
      LSI1SK: `DOC#2026-03-14#${DOC}`,
      entityType: 'Document',
      ownerId: SUB,
      docId: DOC,
      title: 'Attestation',
      docType: 'insurance_certificate',
      docDate: '2026-03-14',
      petIds: [PET],
      status: 'available',
      mime: 'image/jpeg',
      sizeBytes: 1500,
      pages: 2,
      s3Key: vaultKey,
      thumbKey: `vault/${SUB}/${DOC}/thumb.webp`,
      stagingVersionId: '3sL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY',
      processingStartedAt: '2026-12-01T09:00:00.000Z',
      linkCount: 1,
      version: 3,
    };
    const pendingDoc = {
      PK: `USER#${SUB}`,
      SK: `DOC#${DOC_PENDING}`,
      LSI1SK: `DOC#2026-12-01#${DOC_PENDING}`,
      entityType: 'Document',
      ownerId: SUB,
      title: 'Not yet',
      status: 'pending_upload',
      expiresAt: 1800000000,
      version: 1,
    };
    const rejectedDoc = {
      PK: `USER#${SUB}`,
      SK: `DOC#${DOC_REJECTED}`,
      LSI1SK: `DOC#2026-12-01#${DOC_REJECTED}`,
      entityType: 'Document',
      ownerId: SUB,
      title: 'Refused',
      status: 'rejected',
      rejectionReason: 'unsupported_format',
      expiresAt: 1800000000,
      version: 2,
    };
    const contact = {
      PK: `USER#${SUB}`,
      SK: `CONTACT#${CONTACT}`,
      LSI1SK: `CONTACT#clinique du parc#${CONTACT}`,
      GSI1PK: `USER#${SUB}`,
      GSI1SK: 'CONTACT#x',
      entityType: 'VetContact',
      clinicName: 'Clinique du Parc',
      vetName: 'Dr Martin',
      phone: '+33478000000',
      emergency: true,
      version: 2,
    };
    const petDocLink = {
      PK: `PET#${PET}`,
      SK: `PDOC#${DOC}`,
      LSI1SK: `PDOC#2026-03-14#${DOC}`,
      entityType: 'PetDocumentLink',
      docId: DOC,
      title: 'Attestation',
      docType: 'insurance_certificate',
      sortDate: '2026-03-14',
      mime: 'image/jpeg',
      pages: 2,
    };
    const recordLink = {
      PK: `PET#${PET}`,
      SK: `LINK#REC#${REC}#DOC#${DOC}`,
      entityType: 'RecordDocumentLink',
      recordId: REC,
      docId: DOC,
      LSI1SK: 'x',
      LSI2SK: 'y',
    };

    const wire006 = (
      userItems: Record<string, unknown>[],
      petItems: Record<string, unknown>[],
      petStatus = 'active',
    ) => {
      wire();
      ddb
        .on(QueryCommand)
        .callsFake(
          (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
            if (input.IndexName === 'GSI1') return { Items: [{ PK: `PET#${PET}` }] };
            return input.ExpressionAttributeValues[':pk']!.startsWith('PET#')
              ? { Items: [{ ...pet, SK: 'META', status: petStatus }, ...petItems] }
              : { Items: [profile, ...userItems] };
          },
        );
    };
    const archiveOf = (c: Collected) =>
      ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));

    it('[FR-020] [NFR-019] copies the original of an available document to files/Document/<docId>/<name> with its SHA-256 and strips the storage key', async () => {
      wire006([available], []);
      const bytes = Buffer.from('original-jpeg-bytes');
      const openFile = vi.fn().mockResolvedValue(Readable.from([bytes]));
      const c: Collected = { entries: new Map() };
      expect(await runExport(event, { ...baseDeps(collectingWriter(c)), openFile })).toBe('ready');

      expect(openFile).toHaveBeenCalledTimes(1);
      expect(openFile).toHaveBeenCalledWith('documents', vaultKey);
      const path = `files/Document/${DOC}/Attestation.jpg`;
      expect(c.entries.get(path)).toEqual(bytes);
      const data = archiveOf(c);
      expect(data.files).toEqual([
        {
          entityType: 'Document',
          id: DOC,
          path,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      ]);
      const exported = data.entities.Document!;
      expect(exported).toHaveLength(1);
      expect(exported[0]).toMatchObject({ title: 'Attestation', docType: 'insurance_certificate' });
      expect(exported[0]).not.toHaveProperty('s3Key');
      expect(JSON.stringify(data)).not.toContain(vaultKey);
    });

    it('[FR-020] pending and rejected documents are exported as items without files', async () => {
      wire006([pendingDoc, rejectedDoc], []);
      const openFile = vi.fn();
      const c: Collected = { entries: new Map() };
      expect(await runExport(event, { ...baseDeps(collectingWriter(c)), openFile })).toBe('ready');
      expect(openFile).not.toHaveBeenCalled();
      expect([...c.entries.keys()]).toEqual(['README.txt', 'data.json']);
      const data = archiveOf(c);
      expect(data.files).toEqual([]);
      expect(data.entities.Document).toEqual([
        { ownerId: SUB, title: 'Not yet', status: 'pending_upload' },
        {
          ownerId: SUB,
          title: 'Refused',
          status: 'rejected',
          rejectionReason: 'unsupported_format',
        },
      ]);
    });

    it('[FR-020] [FR-024] [NFR-019] exports contacts, PDOC and record-link items; derived attributes (LSI, GSI, version, expiresAt) are dropped', async () => {
      wire006([available, pendingDoc, contact], [petDocLink, recordLink]);
      const openFile = vi.fn().mockResolvedValue(Readable.from([Buffer.from('x')]));
      const c: Collected = { entries: new Map() };
      await runExport(event, { ...baseDeps(collectingWriter(c)), openFile });
      const raw = c.entries.get('data.json')!.toString();
      const data = archiveOf(c);
      expect(data.entities.VetContact).toEqual([
        {
          clinicName: 'Clinique du Parc',
          vetName: 'Dr Martin',
          phone: '+33478000000',
          emergency: true,
        },
      ]);
      expect(data.entities.PetDocumentLink).toHaveLength(1);
      expect(data.entities.PetDocumentLink![0]).toMatchObject({
        docId: DOC,
        sortDate: '2026-03-14',
      });
      expect(data.entities.RecordDocumentLink).toEqual([{ recordId: REC, docId: DOC }]);
      expect(raw).not.toMatch(/LSI|GSI|"version"|expiresAt|"PK"|"SK"|CONTACT#x|PDOC#|LINK#/);
    });

    it('[FR-020] [NFR-019] data-model 006 section 9: stagingVersionId, deleteStep and processingStartedAt are not exported', async () => {
      wire006([{ ...available, deleteStep: 'objects' }], []);
      const c: Collected = { entries: new Map() };
      await runExport(event, {
        ...baseDeps(collectingWriter(c)),
        openFile: vi.fn().mockResolvedValue(Readable.from([Buffer.from('x')])),
      });
      const raw = c.entries.get('data.json')!.toString();
      expect(raw).not.toMatch(/stagingVersionId|deleteStep|processingStartedAt/);
    });

    it('[FR-055] [NFR-020] links of a pet being deleted are left out of the export, contacts stay', async () => {
      wire006([contact], [petDocLink, recordLink], 'deleting');
      const c: Collected = { entries: new Map() };
      await runExport(event, baseDeps(collectingWriter(c)));
      const data = archiveOf(c);
      expect(data.entities.PetDocumentLink).toEqual([]);
      expect(data.entities.RecordDocumentLink).toEqual([]);
      expect(data.entities.VetContact).toHaveLength(1);
    });

    it('[FR-020] a vault original missing in storage is skipped without failing the export', async () => {
      wire006([available], []);
      const openFile = vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('gone'), { name: 'NoSuchKey' }));
      const c: Collected = { entries: new Map() };
      expect(await runExport(event, { ...baseDeps(collectingWriter(c)), openFile })).toBe('ready');
      expect(archiveOf(c).files).toEqual([]);
    });
  });

  describe('007: AI import metadata projection [FR-020] [FR-024] [NFR-019] [NFR-020]', () => {
    const IMP_CONFIRMED = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
    const IMP_READY = '01JH8Z3K6Q2W9V7R5T4N3M2P1B';
    const FILE = '01JH8Z3K6Q2W9V7R5T4N3M2F01';
    const SECRET_NUMBER = '250269800000678';
    const SECRET_NAME = 'Rexy-private-name';
    const SECRET_KEY = `imports/${SUB}/${IMP_CONFIRMED}/${FILE}/original`;
    const meta = (id: string, extra: Record<string, unknown>) => ({
      PK: `IMPORT#${id}`,
      SK: 'META',
      entityType: 'Import',
      ownerId: SUB,
      GSI1PK: `USER#${SUB}`,
      GSI1SK: `IMPORT#2026-12-26T09:12:03.120Z#${id}`,
      target: { kind: 'pet', petId: PET },
      fileCount: 5,
      filesPending: 0,
      pageCount: 6,
      groups: [
        {
          groupId: 'g1',
          identity: { number: SECRET_NUMBER, name: SECRET_NAME },
          assignment: { kind: 'pet', petId: PET },
          matchedPetId: PET,
        },
      ],
      keepOriginals: true,
      processor: 'fake',
      modelId: 'eu.amazon.nova-lite-v1:0',
      configVersion: 'c9a1e2',
      promptVersion: 'p1',
      quotaMonth: '2026-12',
      requestHash: 'f'.repeat(64),
      reason: 'upload_missing',
      workerRequestId: 'req-1',
      leaseUntil: '2026-12-26T09:20:00.000Z',
      continuation: 2,
      confirmProgress: { step: 'records', done: 3, total: 9 },
      originalsJob: { invokedAt: '2026-12-26T09:14:00.000Z', status: 'pending' },
      createdAt: '2026-12-26T09:12:03.120Z',
      submittedAt: '2026-12-26T09:12:40.004Z',
      readyAt: '2026-12-26T09:13:31.880Z',
      lastProgressAt: '2026-12-26T09:13:31.880Z',
      version: 4,
      ...extra,
    });
    const confirmedMeta = meta(IMP_CONFIRMED, {
      status: 'confirmed',
      confirmedAt: '2026-12-26T10:00:00.000Z',
      confirmedBy: SUB,
      quotaCommitted: true,
      version: 9,
    });
    const readyMeta = meta(IMP_READY, { status: 'ready_for_review', expiresAt: 1800868323 });
    const childItems = (id: string): Record<string, unknown>[] => [
      {
        PK: `IMPORT#${id}`,
        SK: `FILE#${FILE}`,
        entityType: 'ImportFile',
        s3Key: SECRET_KEY,
        label: 'Vaccination card of Rexy',
        mime: 'image/jpeg',
        sizeBytes: 1000,
      },
      {
        PK: `IMPORT#${id}`,
        SK: `PAGE#${FILE}#001`,
        entityType: 'ImportPageResult',
        extracted: { holder: 'Claire Private', address: '1 rue du Test' },
      },
      {
        PK: `IMPORT#${id}`,
        SK: 'PROP#g1#rabies_vaccination#01JH90K6Q2W9V7R5T4N3M2P1C',
        entityType: 'ExtractionProposal',
        fields: { product: { value: 'Rabisin', status: 'found' } },
        decision: 'accepted',
      },
      {
        PK: `IMPORT#${id}`,
        SK: 'RPROP#01JH95K6Q2W9V7R5T4N3M2P1D',
        entityType: 'ReminderProposal',
        title: 'Rabies booster',
        decision: 'undecided',
      },
    ];
    const quota = {
      PK: `USER#${SUB}`,
      SK: 'QUOTA#2026-12',
      entityType: 'AiQuotaUsage',
      importsCounted: 3,
      importsCommitted: 2,
      pages: 14,
      expiresAt: 1833321600,
    };

    const wire007 = (partitions: Record<string, Record<string, unknown>[]>) => {
      wire();
      ddb
        .on(QueryCommand)
        .callsFake(
          (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
            if (input.IndexName === 'GSI1')
              return { Items: Object.keys(partitions).map((PK) => ({ PK })) };
            const pkValue = input.ExpressionAttributeValues[':pk']!;
            if (pkValue.startsWith('IMPORT#')) return { Items: partitions[pkValue] ?? [] };
            return { Items: [profile, quota] };
          },
        );
    };
    const run007 = async (partitions: Record<string, Record<string, unknown>[]>) => {
      wire007(partitions);
      const openFile = vi.fn().mockResolvedValue(Readable.from([Buffer.from('x')]));
      const c: Collected = { entries: new Map() };
      expect(await runExport(event, { ...baseDeps(collectingWriter(c)), openFile })).toBe('ready');
      return { c, openFile, data: archiveOf(c) };
    };
    const archiveOf = (c: Collected) =>
      ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));

    it('[FR-020] [NFR-019] the registry plan carries the Import projection and no other 007 type', async () => {
      const { exportPlan } = await import('./registry.ts');
      const plan = exportPlan();
      const entry = plan.find((p) => p.entityType === 'Import');
      expect(entry).toMatchObject({ location: 'import-partition' });
      expect(entry?.projection).toEqual([
        'importId',
        'status',
        'createdAt',
        'submittedAt',
        'confirmedAt',
        'target',
        'processor',
        'modelId',
        'pageCount',
        'fileCount',
        'keepOriginals',
      ]);
      const types = plan.map((p) => p.entityType as string);
      for (const t of [
        'ImportFile',
        'ImportPageResult',
        'ExtractionProposal',
        'ReminderProposal',
        'AiQuotaUsage',
        'AiSpend',
      ])
        expect(types).not.toContain(t);
    });

    it('[FR-020] [NFR-019] exports only the metadata projection of each Import (confirmed and ready), nothing of the groups, keys or workers', async () => {
      const { data } = await run007({
        [`IMPORT#${IMP_CONFIRMED}`]: [confirmedMeta, ...childItems(IMP_CONFIRMED)],
        [`IMPORT#${IMP_READY}`]: [readyMeta, ...childItems(IMP_READY)],
      });
      const imports = data.entities.Import!;
      expect(imports).toHaveLength(2);
      expect(imports.map((i) => i.importId).sort()).toEqual([IMP_CONFIRMED, IMP_READY]);
      const allowed = new Set([
        'importId',
        'status',
        'createdAt',
        'submittedAt',
        'confirmedAt',
        'target',
        'processor',
        'modelId',
        'pageCount',
        'fileCount',
        'keepOriginals',
      ]);
      for (const item of imports) {
        for (const k of Object.keys(item)) expect(allowed.has(k)).toBe(true);
        expect(item.importId).toMatch(/^01JH8Z3K6Q2W9V7R5T4N3M2P1[AB]$/); // CR-007-08: PK is stripped, the id travels as importId
        expect(item).toMatchObject({
          processor: 'fake',
          modelId: 'eu.amazon.nova-lite-v1:0',
          fileCount: 5,
          pageCount: 6,
          keepOriginals: true,
          target: { kind: 'pet', petId: PET },
          createdAt: '2026-12-26T09:12:03.120Z',
        });
      }
      const confirmed = imports.find((i) => i.status === 'confirmed')!;
      expect(confirmed.confirmedAt).toBe('2026-12-26T10:00:00.000Z');
      for (const k of [
        'confirmedBy',
        'groups',
        'requestHash',
        'reason',
        'quotaMonth',
        'configVersion',
        'promptVersion',
        'quotaCommitted',
        'workerRequestId',
        'leaseUntil',
        'continuation',
        'confirmProgress',
        'originalsJob',
        'ownerId',
        'filesPending',
        'lastProgressAt',
        'readyAt',
        'GSI1PK',
        'GSI1SK',
        'PK',
        'SK',
        'version',
        'expiresAt',
        'entityType',
      ])
        expect(confirmed).not.toHaveProperty(k);
      const ready = imports.find((i) => i.status === 'ready_for_review')!;
      expect(ready).not.toHaveProperty('expiresAt');
    });

    it('[FR-020] [NFR-019] no FILE#, PAGE#, PROP#, RPROP# item, S3 key or extracted value reaches the archive; no file is copied', async () => {
      const { data, c, openFile } = await run007({
        [`IMPORT#${IMP_CONFIRMED}`]: [confirmedMeta, ...childItems(IMP_CONFIRMED)],
      });
      for (const t of ['ImportFile', 'ImportPageResult', 'ExtractionProposal', 'ReminderProposal'])
        expect(data.entities).not.toHaveProperty(t);
      const text = JSON.stringify(data);
      for (const secret of [
        SECRET_KEY,
        SECRET_NUMBER,
        SECRET_NAME,
        'Claire Private',
        'Rabisin',
        'Rabies booster',
        'Vaccination card',
        `FILE#${FILE}`,
        'PROP#',
        'RPROP#',
        'PAGE#',
      ])
        expect(text).not.toContain(secret);
      expect(openFile).not.toHaveBeenCalled();
      expect(data.files).toEqual([]);
      expect([...c.entries.keys()].filter((n) => n.startsWith('files/'))).toEqual([]);
    });

    it('[FR-024] [NFR-020] AiQuotaUsage (a counter in the user partition) is not exported', async () => {
      const { data } = await run007({
        [`IMPORT#${IMP_CONFIRMED}`]: [confirmedMeta],
      });
      expect(data.entities).not.toHaveProperty('AiQuotaUsage');
      expect(JSON.stringify(data)).not.toContain('QUOTA#');
      expect(JSON.stringify(data)).not.toContain('importsCounted');
    });

    it('[FR-020] an account without any import yields an empty Import list', async () => {
      const { data } = await run007({});
      expect(data.entities.Import ?? []).toEqual([]);
    });

    it('[NFR-019] [NFR-029] every DynamoDB command of the 007 export is reserved-word safe', async () => {
      await run007({ [`IMPORT#${IMP_CONFIRMED}`]: [confirmedMeta, ...childItems(IMP_CONFIRMED)] });
      expectAllCommandsSafe(ddb);
    });
  });

  describe('008: feedback projection and AiConfig exclusion [FR-212] [NFR-019] [NFR-020]', () => {
    const FB_GENERAL = '01JG3K6Q2W9V7R5T4N3M2P1AAA';
    const FB_REPORT = '01JG3M6Q2W9V7R5T4N3M2P1BBB';
    const feedbackItems = [
      {
        PK: `USER#${SUB}`,
        SK: `FEEDBACK#${FB_GENERAL}`,
        entityType: 'Feedback',
        GSI2PK: 'FEEDBACK#open',
        GSI2SK: `2026-12-28T09:12:00.000Z#idea#${SUB}#${FB_GENERAL}`,
        category: 'idea',
        text: 'Export the calendar',
        context: { screen: '/app/calendar' },
        status: 'open',
        createdAt: '2026-12-28T09:12:00.000Z',
        requestHash: 'a'.repeat(64),
        version: 1,
      },
      {
        PK: `USER#${SUB}`,
        SK: `FEEDBACK#${FB_REPORT}`,
        entityType: 'Feedback',
        GSI2PK: 'FEEDBACK#resolved',
        GSI2SK: `2026-12-28T09:20:00.000Z#extraction_problem#${SUB}#${FB_REPORT}`,
        category: 'extraction_problem',
        text: 'Lot is A123B',
        importRef: {
          importId: '01JG2K6Q2W9V7R5T4N3M2P1CCC',
          proposalId: '01JG2P6Q2W9V7R5T4N3M2P1DDD',
          field: 'batch',
          fileId: '01JG2F6Q2W9V7R5T4N3M2P1EEE',
          page: 2,
          source: 'upload',
          docId: 'doc-secret',
        },
        pagePermissionUntil: '2027-01-27T09:20:00.000Z',
        status: 'resolved',
        createdAt: '2026-12-28T09:20:00.000Z',
        resolvedAt: '2027-01-03T14:00:00.000Z',
        resolvedBy: 'staff-sub-secret',
        expiresAt: 1830528000,
        requestHash: 'b'.repeat(64),
        version: 2,
      },
    ];
    const aiConfig = { PK: 'CONFIG#ai', SK: 'CURRENT', entityType: 'AiConfig', activeModelId: 'x' };

    const runFeedback = async () => {
      wire();
      ddb
        .on(QueryCommand)
        .callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
          const pk = input.ExpressionAttributeValues[':pk'];
          if (pk === `USER#${SUB}`) return { Items: [profile, ...feedbackItems, aiConfig] };
          return { Items: [] };
        });
      const c: Collected = { entries: new Map() };
      expect(await runExport(event, baseDeps(collectingWriter(c)))).toBe('ready');
      return ExportArchiveSchema.parse(JSON.parse(c.entries.get('data.json')!.toString()));
    };

    it('[FR-212] [NFR-019] the registry plan exports Feedback with the CL-24 projection and no AiConfig', async () => {
      const { exportPlan } = await import('./registry.ts');
      const plan = exportPlan();
      const entry = plan.find((p) => p.entityType === 'Feedback');
      expect(entry).toMatchObject({ location: 'user-partition' });
      expect(entry?.projection).toEqual([
        'feedbackId',
        'category',
        'text',
        'context',
        'importRef',
        'status',
        'createdAt',
        'resolvedAt',
      ]);
      const types = plan.map((p) => p.entityType as string);
      expect(types).not.toContain('AiConfig');
      expect(types).not.toContain('AiConfigHistory');
    });

    it('[FR-212] [NFR-019] exports open and resolved feedback with only the CL-24 attributes', async () => {
      const data = await runFeedback();
      const list = data.entities.Feedback!;
      expect(list.map((f) => f.feedbackId).sort()).toEqual([FB_GENERAL, FB_REPORT].sort());
      const allowed = new Set([
        'feedbackId',
        'category',
        'text',
        'context',
        'importRef',
        'status',
        'createdAt',
        'resolvedAt',
      ]);
      for (const f of list) for (const k of Object.keys(f)) expect(allowed.has(k)).toBe(true);
      const general = list.find((f) => f.feedbackId === FB_GENERAL)!;
      expect(general).toMatchObject({
        category: 'idea',
        text: 'Export the calendar',
        context: { screen: '/app/calendar' },
        status: 'open',
        createdAt: '2026-12-28T09:12:00.000Z',
      });
      expect(general).not.toHaveProperty('resolvedAt');
      const report = list.find((f) => f.feedbackId === FB_REPORT)!;
      expect(report).toMatchObject({
        status: 'resolved',
        resolvedAt: '2027-01-03T14:00:00.000Z',
        importRef: { importId: '01JG2K6Q2W9V7R5T4N3M2P1CCC', field: 'batch' },
      });
      expect(Object.keys(report.importRef as object).sort()).toEqual(['field', 'importId']);
    });

    it('[FR-212] [NFR-019] never exports page permission dates, requestHash, resolver, TTL or keys', async () => {
      const data = await runFeedback();
      for (const f of data.entities.Feedback!)
        for (const k of [
          'pagePermissionUntil',
          'requestHash',
          'resolvedBy',
          'expiresAt',
          'version',
          'PK',
          'SK',
          'GSI2PK',
          'GSI2SK',
          'entityType',
        ])
          expect(f).not.toHaveProperty(k);
      const text = JSON.stringify(data);
      for (const secret of ['2027-01-27', 'staff-sub-secret', 'doc-secret', 'proposalId', 'fileId'])
        expect(text).not.toContain(secret);
    });

    it('[FR-212] [NFR-020] AiConfig (global) is never exported', async () => {
      const data = await runFeedback();
      expect(data.entities).not.toHaveProperty('AiConfig');
      expect(JSON.stringify(data)).not.toContain('CONFIG#ai');
      expect(JSON.stringify(data)).not.toContain('activeModelId');
    });
  });

  it('[FR-024] aborts and cancels when the account is deleting', async () => {
    wire({ profile: { ...profile, status: 'deleting' } });
    const zip = vi.fn();
    expect(await runExport(event, baseDeps(zip))).toBe('cancelled');
    expect(zip).not.toHaveBeenCalled();
    const cancel = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(cancel.UpdateExpression).toContain('REMOVE #g1, #g2');
    expect(cancel.ExpressionAttributeValues).toMatchObject({
      ':cancelled': 'cancelled',
      ':pending': 'pending',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('[FR-021] skips an export that is no longer pending (retry after success)', async () => {
    wire({ job: { status: 'ready' } });
    const zip = vi.fn();
    expect(await runExport(event, baseDeps(zip))).toBe('skipped');
    expect(zip).not.toHaveBeenCalled();
  });

  it('[FR-021] discards the result when the export was cancelled while building', async () => {
    wire();
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' }));
    expect(await runExport(event, baseDeps(collectingWriter({ entries: new Map() })))).toBe(
      'cancelled',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('[NFR-029] retries a throttled read, then succeeds', async () => {
    wire();
    let first = true;
    ddb.on(QueryCommand).callsFake((input: { IndexName?: string }) => {
      if (first) {
        first = false;
        throw Object.assign(new Error('t'), { name: 'ProvisionedThroughputExceededException' });
      }
      return input.IndexName === 'GSI1' ? { Items: [] } : { Items: [profile] };
    });
    expect(await runExport(event, baseDeps(collectingWriter({ entries: new Map() })))).toBe(
      'ready',
    );
  });

  it('[NFR-029] a failure throws (async retry) and logs no personal data', async () => {
    wire();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failing: ZipWriter = () => Promise.reject(new Error(`boom for ${EMAIL}`));
    // runExport propagates; the Lambda entry point logs only the error name.
    await expect(runExport(event, baseDeps(failing))).rejects.toThrow();
    await expect(handler(event)).rejects.toThrow();
    for (const call of error.mock.calls) expect(JSON.stringify(call)).not.toContain(EMAIL);
    error.mockRestore();
  });

  it('[NFR-019] stripInternal removes keys, indexes and technical attributes', () => {
    expect(
      stripInternal({
        PK: 'a',
        SK: 'b',
        GSI2PK: 'c',
        LSI2SK: 'd',
        entityType: 'X',
        version: 1,
        expiresAt: 1,
        s3Key: 'k',
        name: 'n',
      }),
    ).toEqual({ name: 'n' });
  });

  it('[NFR-019] [FR-080] 005: stripInternal drops searchText (and the LSI keys) but keeps the record texts', () => {
    expect(
      stripInternal({
        searchText: 'nobivac msd',
        LSI1SK: 'REC#x',
        LSI2SK: 'REC#y',
        product: 'Nobivac',
        notes: 'RAS',
        completedAt: '2026-12-20T08:05:00.000Z',
      }),
    ).toEqual({ product: 'Nobivac', notes: 'RAS', completedAt: '2026-12-20T08:05:00.000Z' });
  });

  it('[NFR-019] [DM-2] stripInternal converts DynamoDB sets to sorted arrays and drops materialisedSeqs', () => {
    expect(
      stripInternal({
        materialisedSeqs: new Set([10, 2]),
        channels: new Set(['inapp', 'email']),
        nums: new Set([10, 9, 2]),
      }),
    ).toEqual({ channels: ['email', 'inapp'], nums: [2, 9, 10] });
    expect(JSON.stringify(stripInternal({ s: new Set(['b', 'a']) }))).toBe('{"s":["a","b"]}');
  });
});
