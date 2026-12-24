// Tests of the photo processing [US-020] [FR-056] [NFR-012] [NFR-021] (T018).
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { cropPhoto, PhotoInProgressError, processScanned, setPhotoDeps } from './photo.ts';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../test-fixtures/photos');
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = 'ZJDX5K8Q2N3V4W5X6Y7Z8A9BCD'.slice(0, 26);
const PHOTO = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
const ref = { sub: SUB, petId: PET, photoId: PHOTO };
const NOW = new Date('2026-12-23T10:00:00.000Z');
const STAGING = `uploads/${SUB}/photos/${PET}/${PHOTO}`;

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);

const body = (file: string) => sdkStreamMixin(Readable.from([readFileSync(join(dir, file))]));
const condFail = (item?: Record<string, unknown>) =>
  Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException', Item: item });
const upload = (extra: Record<string, unknown> = {}) => ({
  ownerId: SUB,
  status: 'pending',
  requestedAt: '2026-12-23T09:59:00.000Z',
  expiresAt: Math.floor(NOW.getTime() / 1000) + 3600,
  ...extra,
});
const deleted = () => s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input.Key);
const puts = () => s3.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
const updatesOf = (sk: string) =>
  ddb.commandCalls(UpdateCommand).filter((c) => c.args[0].input.Key?.SK === sk);

beforeEach(() => {
  ddb.reset();
  s3.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'truffe-pet-health-dev-documents-123456789012';
  setPhotoDeps({ now: () => NOW });
  ddb.on(GetCommand).resolves({ Item: upload() });
  ddb.on(UpdateCommand).resolves({});
  s3.on(DeleteObjectCommand).resolves({});
  s3.on(PutObjectCommand).resolves({});
});

describe('[FR-056] processScanned', () => {
  it('[NFR-021] [NFR-035] reads and deletes the staging object by the scanned versionId', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    expect(await processScanned(ref, 'clean', 'v-123')).toBe('ready');
    const del = s3
      .commandCalls(DeleteObjectCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.Key === STAGING);
    expect(del?.VersionId).toBe('v-123');
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.VersionId).toBe('v-123');
  });

  it('clean: writes three tagged renditions, switches META, deletes staging, ready', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    ddb
      .on(UpdateCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .resolves({ Attributes: { photoId: '01JEAAAA000000000000000000', photoRev: 3 } });
    expect(await processScanned(ref, 'clean')).toBe('ready');
    const p = puts();
    expect(p).toHaveLength(3);
    expect(
      p.every((x) => x.Tagging === 'scan-status=clean' && x.ContentType === 'image/webp'),
    ).toBe(true);
    expect(deleted()).toContain(STAGING);
    expect(deleted().some((k) => k?.includes('01JEAAAA000000000000000000/display-3.webp'))).toBe(
      true,
    );
    const meta = updatesOf('META')[0]!.args[0].input;
    expect(meta.ConditionExpression).toContain('photoRequestedAt < :req');
    expect(meta.ExpressionAttributeValues?.[':req']).toBe('2026-12-23T09:59:00.000Z');
    const last = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(last.ExpressionAttributeValues?.[':status']).toBe('ready');
  });

  it('infected: staging deleted, rejected infected, nothing written', async () => {
    expect(await processScanned(ref, 'infected')).toBe('infected');
    expect(deleted()).toEqual([STAGING]);
    expect(puts()).toHaveLength(0);
    const last = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(last.ExpressionAttributeValues).toMatchObject({
      ':status': 'rejected',
      ':reason': 'infected',
    });
  });

  it('error: rejected scan_error', async () => {
    expect(await processScanned(ref, 'error')).toBe('scan_error');
    expect(deleted()).toEqual([STAGING]);
    const last = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(last.ExpressionAttributeValues?.[':reason']).toBe('scan_error');
  });

  it('unsupported content (PDF renamed .jpg): rejected unsupported', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('pdf-renamed.jpg') });
    expect(await processScanned(ref, 'clean')).toBe('unsupported');
    expect(puts()).toHaveLength(0);
    expect(deleted()).toContain(STAGING);
  });

  it('duplicate event on a finished upload is a no-op', async () => {
    ddb.on(UpdateCommand).rejects(condFail({ status: 'ready' }));
    expect(await processScanned(ref, 'clean')).toBe('duplicate');
    expect(s3.calls()).toHaveLength(0);
  });

  it('a fresh processing item makes the delivery retry', async () => {
    ddb.on(UpdateCommand).rejects(condFail({ status: 'processing' }));
    await expect(processScanned(ref, 'clean')).rejects.toBeInstanceOf(PhotoInProgressError);
  });

  it('the takeover condition uses the 70 s threshold (F-06)', async () => {
    await processScanned(ref, 'infected');
    const v = updatesOf(`PHOTOUP#${PHOTO}`)[0]!.args[0].input.ExpressionAttributeValues;
    expect(v?.[':stale']).toBe('2026-12-23T09:58:50.000Z');
  });

  it('[NFR-035] missing upload item: staging deleted, nothing written', async () => {
    ddb.on(GetCommand).resolves({});
    expect(await processScanned(ref, 'clean')).toBe('gone');
    expect(deleted()).toEqual([STAGING]);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('pet archived mid-flight: renditions rolled back, rejected pet_not_active', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    ddb
      .on(UpdateCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .rejects(condFail({ ownerId: SUB, status: 'deceased' }));
    expect(await processScanned(ref, 'clean')).toBe('pet_not_active');
    expect(deleted().filter((k) => k?.startsWith('photos/'))).toHaveLength(3);
    const last = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(last.ExpressionAttributeValues?.[':reason']).toBe('pet_not_active');
  });

  it('an older upload finishing last is superseded and its files removed', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    ddb
      .on(UpdateCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .rejects(condFail({ ownerId: SUB, status: 'active', photoId: 'NEWER00000000000000000000A' }));
    expect(await processScanned(ref, 'clean')).toBe('superseded');
    expect(deleted().filter((k) => k?.startsWith('photos/'))).toHaveLength(3);
    expect(deleted()).toContain(STAGING);
  });

  it('[FR-056] crash recovery (CR-03): the retry deletes the previous folder recorded on the upload', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    ddb.on(GetCommand).resolves({
      Item: upload({ previousPhotoId: '01JEAAAA000000000000000000', previousPhotoRev: 3 }),
    });
    ddb
      .on(UpdateCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .rejects(condFail({ ownerId: SUB, status: 'active', photoId: PHOTO }));
    expect(await processScanned(ref, 'clean')).toBe('ready');
    const old = deleted().filter((k) => k?.includes('01JEAAAA000000000000000000/'));
    expect(old.length).toBeGreaterThan(0);
    expect(old.some((k) => k?.endsWith('display-3.webp'))).toBe(true);
    expect(deleted()).toContain(STAGING);
  });

  it('[FR-056] crash recovery (CR-03): nothing is deleted when no previous photo is recorded', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('plain.png') });
    ddb
      .on(UpdateCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .rejects(condFail({ ownerId: SUB, status: 'active', photoId: PHOTO }));
    expect(await processScanned(ref, 'clean')).toBe('ready');
    expect(deleted()).toEqual([STAGING]);
  });
});

describe('[FR-056] cropPhoto', () => {
  const request = { kind: 'photo-crop' as const, ...ref, crop: { left: 0.1, top: 0, size: 0.8 } };
  it('re-renders display and thumb with rev + 1 and deletes the previous rev', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { ownerId: SUB, status: 'active', photoId: PHOTO, photoRev: 2 } });
    s3.on(GetObjectCommand).resolves({ Body: body('plain.webp') });
    expect(await cropPhoto(request)).toEqual({ ok: true, rev: 3 });
    expect(puts().map((p) => p.Key)).toEqual([
      expect.stringContaining('display-3.webp'),
      expect.stringContaining('thumb-3.webp'),
    ]);
    expect(deleted().map(String)).toEqual([
      expect.stringContaining('display-2.webp'),
      expect.stringContaining('thumb-2.webp'),
    ]);
    const v = updatesOf('META')[0]!.args[0].input.ExpressionAttributeValues;
    expect(v).toMatchObject({ ':new': 3, ':old': 2, ':crop': request.crop });
  });

  it('not the current photo: superseded, nothing written', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { ownerId: SUB, status: 'active', photoId: 'OTHER', photoRev: 1 } });
    expect(await cropPhoto(request)).toEqual({ ok: false, reason: 'superseded' });
    expect(s3.calls()).toHaveLength(0);
  });

  it('archived pet: pet_not_active', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { ownerId: SUB, status: 'rehomed', photoId: PHOTO, photoRev: 1 } });
    expect(await cropPhoto(request)).toEqual({ ok: false, reason: 'pet_not_active' });
  });
});
