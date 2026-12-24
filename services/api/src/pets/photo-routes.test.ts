// Tests of the photo routes [US-020] [FR-056] [NFR-011] [NFR-012] (T017).
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { httpRouter } from '../platform/router.ts';
import { photoRoutes, setPhotoLambdaClient, setPhotoRouteDeps } from './photo-routes.ts';

const PET = '8JDX5K8Q2N3V4W5X6Y7Z8A9BCD';
const PHOTO = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
const NOW = new Date('2026-12-23T10:00:00.000Z');

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const s3 = mockClient(S3Client);
const lambdaMock = mockClient(LambdaClient);
const handler = withPlatform(httpRouter(photoRoutes));

const call = (
  method: string,
  path: string,
  body?: unknown,
  claims = {},
  params: Record<string, string> = { petId: PET },
) =>
  handler(
    jwtEvent({
      method,
      path,
      pathParameters: params,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      claims: accessClaims(claims),
    }),
    lambdaContext(),
  ).then(asStructured);

const pet = (extra: Record<string, unknown> = {}) => ({
  PK: `PET#${PET}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  ...extra,
});
const uploadsPath = `/v1/pets/${PET}/photo/uploads`;
const post = (b: unknown) => call('POST', uploadsPath, b);

beforeEach(() => {
  ddb.reset();
  s3.reset();
  lambdaMock.reset();
  clearSessionCache();
  Object.assign(process.env, {
    MAIN_TABLE_NAME: 'main',
    DOCUMENTS_BUCKET: BUCKET,
    DOC_PROCESSOR_FUNCTION_NAME: 'doc-processor',
    AWS_REGION: 'eu-west-1',
    AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'secret',
  });
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  setPhotoRouteDeps({
    now: () => NOW,
    newId: () => PHOTO,
  });
  setPhotoLambdaClient(undefined);
  ddb.on(GetCommand).resolves({ Item: pet() });
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  s3.on(DeleteObjectCommand).resolves({});
});

describe('POST /photo/uploads', () => {
  it('[FR-056] returns a presigned POST with the exact key and the policy conditions', async () => {
    const res = await post({ contentType: 'image/heic', sizeBytes: 4_000_000 });
    expect(res.statusCode).toBe(201);
    const out = bodyOf(res) as {
      photoId: string;
      upload: { url: string; fields: Record<string, string> };
      expiresAt: string;
    };
    expect(out.photoId).toBe(PHOTO);
    expect(out.upload.url).toBe(`https://${BUCKET}.s3.eu-west-1.amazonaws.com/`);
    expect(out.expiresAt).toBe('2026-12-23T10:10:00.000Z');
    const f = out.upload.fields;
    expect(f.key).toBe(`uploads/${SUB}/photos/${PET}/${PHOTO}`);
    expect(f['Content-Type']).toBe('image/heic');
    expect(Object.keys(f).some((k) => /tagging/i.test(k))).toBe(false);
    const policy = JSON.parse(Buffer.from(f.Policy!, 'base64').toString()) as {
      expiration: string;
      conditions: unknown[];
    };
    const ttlMs = new Date(policy.expiration).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(590_000);
    expect(ttlMs).toBeLessThanOrEqual(600_000);
    expect(policy.conditions).toEqual(
      expect.arrayContaining([
        { bucket: BUCKET },
        { key: f.key },
        ['content-length-range', 1, 10_485_760],
      ]),
    );
    expect(JSON.stringify(policy.conditions)).toContain('image/heic');
    expect(JSON.stringify(policy)).not.toMatch(/tagging/i);
    expect(f['X-Amz-Signature']).toMatch(/^[0-9a-f]{64}$/);
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.Item).toMatchObject({
      SK: `PHOTOUP#${PHOTO}`,
      status: 'pending',
      ownerId: SUB,
      version: 1,
    });
    expect(put.Item?.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 86_400);
  });

  it('[FR-056] 15 MB declared gives 413 with maxBytes', async () => {
    const res = await post({ contentType: 'image/jpeg', sizeBytes: 15 * 1024 * 1024 });
    expect(res.statusCode).toBe(413);
    expect(bodyOf(res)).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      details: { maxBytes: 10_485_760 },
    });
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-009] application/pdf gives 400', async () => {
    const res = await post({ contentType: 'application/pdf', sizeBytes: 1000 });
    expect(res.statusCode).toBe(400);
  });

  it('[FR-056] an archived pet gives 409 read-only', async () => {
    ddb.on(GetCommand).resolves({ Item: pet({ status: 'deceased' }) });
    const res = await post({ contentType: 'image/png', sizeBytes: 1000 });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it('[NFR-010] another owner gets 404', async () => {
    ddb.on(GetCommand).resolves({ Item: pet({ ownerId: 'someone-else' }) });
    expect((await post({ contentType: 'image/png', sizeBytes: 1000 })).statusCode).toBe(404);
  });

  it('[NFR-011] applies pet-photo-sub then pet-photo-ip', async () => {
    await post({ contentType: 'image/png', sizeBytes: 1000 });
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => String((c.args[0].input.Key as { PK: string }).PK));
    expect(scopes.some((k) => k.includes('pet-photo-sub'))).toBe(true);
    expect(scopes.some((k) => k.includes('pet-photo-ip'))).toBe(true);
  });

  it('[NFR-011] over the account limit gives 429', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 21 } });
    expect((await post({ contentType: 'image/png', sizeBytes: 1000 })).statusCode).toBe(429);
  });

  it('[NFR-009] a missing token gives 401', async () => {
    const res = asStructured(
      await handler(jwtEvent({ method: 'POST', path: uploadsPath, claims: {} }), lambdaContext()),
    );
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /photo/uploads/{photoId}', () => {
  const get = () =>
    call('GET', `${uploadsPath}/${PHOTO}`, undefined, {}, { petId: PET, photoId: PHOTO });
  const stored = (extra: Record<string, unknown> = {}) => ({
    ownerId: SUB,
    status: 'processing',
    expiresAt: Math.floor(NOW.getTime() / 1000) + 3600,
    ...extra,
  });

  it('[FR-056] returns the status', async () => {
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } })
      .resolves({ Item: stored() });
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ photoId: PHOTO, status: 'processing' });
  });

  it('[FR-056] rejected carries the reason', async () => {
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } })
      .resolves({ Item: stored({ status: 'rejected', reason: 'infected' }) });
    expect(bodyOf(await get())).toEqual({ photoId: PHOTO, status: 'rejected', reason: 'infected' });
  });

  it('[FR-056] ready returns the photo block when current', async () => {
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } })
      .resolves({ Item: pet({ photoId: PHOTO, photoRev: 1 }) });
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } })
      .resolves({ Item: stored({ status: 'ready' }) });
    const out = bodyOf(await get()) as { photo?: { photoId: string; thumbUrl: string } };
    expect(out.photo?.photoId).toBe(PHOTO);
    expect(out.photo?.thumbUrl).toContain('thumb-1.webp');
  });

  it('unknown, expired or foreign upload gives 404', async () => {
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } }).resolves({});
    expect((await get()).statusCode).toBe(404);
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } })
      .resolves({ Item: stored({ expiresAt: 1 }) });
    expect((await get()).statusCode).toBe(404);
    ddb
      .on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` } })
      .resolves({ Item: stored({ ownerId: 'x' }) });
    expect((await get()).statusCode).toBe(404);
  });
});

describe('PUT /photo/crop', () => {
  const body = { photoId: PHOTO, crop: { left: 0.1, top: 0, size: 0.8 } };
  const put = (b: unknown = body) => call('PUT', `/v1/pets/${PET}/photo/crop`, b);

  it('[NFR-011] [NFR-031] the crop route is rate limited (pet-photo-sub, pet-photo-ip) and 429 over the limit', async () => {
    await put();
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => String((c.args[0].input.Key as { PK: string }).PK));
    expect(scopes.some((k) => k.includes('pet-photo-sub'))).toBe(true);
    expect(scopes.some((k) => k.includes('pet-photo-ip'))).toBe(true);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 9999 } });
    expect((await put()).statusCode).toBe(429);
  });
  const withPhoto = () =>
    ddb.on(GetCommand).resolves({ Item: pet({ photoId: PHOTO, photoRev: 2 }) });
  const reply = (o: unknown) => ({ Payload: Buffer.from(JSON.stringify(o)) }) as never;

  it('[FR-056] invokes doc-processor synchronously and returns the photo', async () => {
    withPhoto();
    lambdaMock.on(InvokeCommand).resolves(reply({ ok: true, rev: 3 }));
    const res = await put();
    expect(res.statusCode).toBe(200);
    const input = lambdaMock.commandCalls(InvokeCommand)[0]!.args[0].input;
    expect(input.InvocationType).toBe('RequestResponse');
    expect(JSON.parse(Buffer.from(input.Payload as Uint8Array).toString())).toMatchObject({
      kind: 'photo-crop',
      sub: SUB,
      petId: PET,
      photoId: PHOTO,
      crop: body.crop,
    });
  });

  it('[FR-056] a photoId that is not current gives 409 VERSION_CONFLICT', async () => {
    withPhoto();
    const res = await put({ ...body, photoId: '01JFA0P6M3Q8R2S4T6V8W0X2Y5' });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(lambdaMock.commandCalls(InvokeCommand)).toHaveLength(0);
  });

  it('[FR-056] processor superseded gives 409', async () => {
    withPhoto();
    lambdaMock.on(InvokeCommand).resolves(reply({ ok: false, reason: 'superseded' }));
    expect((await put()).statusCode).toBe(409);
  });

  it('[FR-056] a timeout or a function error gives 503', async () => {
    withPhoto();
    lambdaMock.on(InvokeCommand).rejects(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    expect((await put()).statusCode).toBe(503);
    lambdaMock
      .on(InvokeCommand)
      .resolves({ FunctionError: 'Unhandled', Payload: Buffer.from('{}') } as never);
    expect((await put()).statusCode).toBe(503);
  });

  it('[FR-056] invalid crop gives 400; archived pet gives 409 read-only', async () => {
    withPhoto();
    expect((await put({ photoId: PHOTO, crop: { left: 2, top: 0, size: 1 } })).statusCode).toBe(
      400,
    );
    ddb.on(GetCommand).resolves({ Item: pet({ status: 'rehomed', photoId: PHOTO, photoRev: 2 }) });
    expect(bodyOf(await put())).toMatchObject({ code: 'RESOURCE_READ_ONLY' });
  });
});

describe('DELETE /photo', () => {
  const del = () => call('DELETE', `/v1/pets/${PET}/photo`);

  it('[FR-056] removes the attributes (keeping photoRequestedAt) then deletes the renditions', async () => {
    ddb.on(GetCommand).resolves({ Item: pet({ photoId: PHOTO, photoRev: 2 }) });
    ddb.on(UpdateCommand).resolves({ Attributes: { photoId: PHOTO, photoRev: 2 } });
    const res = await del();
    expect(res.statusCode).toBe(204);
    const upd = ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input;
    expect(upd.UpdateExpression).toContain('REMOVE photoId, photoKey, photoRev, photoCrop');
    expect(upd.UpdateExpression).toContain('SET photoRequestedAt = :now');
    expect(upd.UpdateExpression).not.toMatch(/REMOVE[^S]*photoRequestedAt/);
    expect(s3.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input.Key)).toEqual([
      `photos/${SUB}/${PET}/${PHOTO}/source.webp`,
      `photos/${SUB}/${PET}/${PHOTO}/display-2.webp`,
      `photos/${SUB}/${PET}/${PHOTO}/thumb-2.webp`,
    ]);
  });

  it('[FR-056] a pet without a photo answers 204 and writes nothing', async () => {
    expect((await del()).statusCode).toBe(204);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-056] a failed S3 delete does not fail the request', async () => {
    ddb.on(GetCommand).resolves({ Item: pet({ photoId: PHOTO, photoRev: 1 }) });
    ddb.on(UpdateCommand).resolves({ Attributes: { photoId: PHOTO, photoRev: 1 } });
    s3.on(DeleteObjectCommand).rejects(new Error('boom'));
    expect((await del()).statusCode).toBe(204);
  });

  it('[NFR-010] archived pet gives 409; other owner gives 404', async () => {
    ddb.on(GetCommand).resolves({ Item: pet({ status: 'deceased' }) });
    expect((await del()).statusCode).toBe(409);
    ddb.on(GetCommand).resolves({ Item: pet({ ownerId: 'x' }) });
    expect((await del()).statusCode).toBe(404);
  });
});
