import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import { makeLargeFile } from '../../../services/api/test-fixtures/photos/large-file.ts';
import {
  api,
  cleanupSuite,
  createManyPets,
  createPet,
  download,
  eicarBytes,
  getPet,
  hasMetadata,
  idemKey,
  issuePath,
  LATENCY_BUDGET_MS,
  normIssues,
  p95,
  s3KeysUnder,
  setStatus,
  sleep,
  startSuite,
  token,
  uploadAndWait,
  uploadBytes,
  waitForPhoto,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-020] [FR-048] [FR-049] [FR-052] [FR-056] [FR-057] [FR-058] [NFR-001] [NFR-010] [NFR-012] [NFR-021] [NFR-034]
 * Dev acceptance of US-020 (T037). Opt-in: RUN_ACCEPTANCE=1 and the variables of tests/acceptance/identity/helpers.ts.
 * ONE user (1 Cognito email), reused by every test. Budget: <= 30 creates/h and <= 20 photo requests/h per account.
 * Photos: bounded poll <= 180 s. The HEIC case is skipped when services/api/test-fixtures/photos/gps.heic is absent
 * (generated in CI or on a Mac, see the fixtures README); the JPEG GPS case always runs.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn('[T037] US-020 acceptance skipped: set RUN_ACCEPTANCE=1.');
}

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../services/api/test-fixtures/photos/${name}`, import.meta.url));
const HEIC = fixture('gps.heic');
const JPEG_GPS = fixture('gps-orientation-6.jpg');
const hasHeic = existsSync(HEIC);
if (enabled && !hasHeic) {
  console.warn(
    '[T037] gps.heic is absent: the HEIC upload case is skipped (generate it in CI or on a Mac).',
  );
}

const REX = { name: 'Rex', species: 'dog', birthDate: { date: '2022-05-14' } };
const CHIP = '250269812345678';

describe.skipIf(!enabled)('US-020 acceptance (dev)', { timeout: 120_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  const reads: number[] = [];
  const writes: number[] = [];

  beforeAll(async () => {
    s = await startSuite('p20');
  });
  afterAll(async () => {
    await cleanupSuite(s);
  });

  it('[FR-048] [FR-049] create a dog with a microchip', async () => {
    const res = await createPet(s, {
      ...REX,
      identification: { type: 'microchip', number: CHIP, date: '2022-07-01' },
    });
    writes.push(res.ms);
    expect(res.status).toBe(201);
    expect(res.headers.get('etag')).toMatch(/^"v\d+"$/);
    expect(res.body.pet.name).toBe('Rex');
    expect(res.body.identification).toMatchObject({ type: 'microchip', normalisedNumber: CHIP });
    expect(res.body.derived.identification).toMatchObject({ isoCompliant: true });
    rexId = res.body.pet.petId;
    const got = await getPet(s, rexId);
    reads.push(got.ms);
    expect(got.body.pet.name).toBe('Rex');
  });

  it('[FR-048] missing name and species: 400, both fields flagged, nothing created', async () => {
    const res = await api<ErrBody>(s.rt, 'POST', '/v1/pets', {
      token: token(s),
      body: {},
      headers: { 'idempotency-key': idemKey(s) },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    const paths = (res.body.details?.issues ?? []).map(issuePath);
    expect(paths).toEqual(expect.arrayContaining(['name', 'species']));
  });

  it('[FR-049] non-ISO chip: warning, still saved', async () => {
    const res = await createPet(s, {
      name: 'Pixel',
      species: 'cat',
      identification: { type: 'microchip', number: '98100012345' },
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings.map((w) => w.code)).toContain('identification_not_iso');
    expect(res.body.derived.identification).toMatchObject({ isoCompliant: false });
  });

  it('[FR-049] tattoo applied 2012-02-10: flagged as not accepted for EU travel', async () => {
    const res = await createPet(s, {
      name: 'Tatou',
      species: 'dog',
      identification: { type: 'tattoo', number: 'ABC123', date: '2012-02-10' },
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings.map((w) => w.code)).toContain('tattoo_not_eu_accepted');
    expect(res.body.derived.identification).toMatchObject({ tattooEu: 'not_accepted' });
  });

  it('[FR-052] duplicate number: warning naming Rex, creation continues; the check route agrees', async () => {
    const check = await api<{ duplicates: { petId: string; name: string }[] }>(
      s.rt,
      'POST',
      '/v1/pets/identification-check',
      { token: token(s), body: { type: 'microchip', number: CHIP } },
    );
    expect(check.status).toBe(200);
    expect(check.body.duplicates.map((d) => d.name)).toContain('Rex');
    const res = await createPet(s, {
      name: 'Max',
      species: 'dog',
      identification: { type: 'microchip', number: CHIP },
    });
    expect(res.status).toBe(201);
    const dup = res.body.warnings.find((w) => w.code === 'identification_duplicate');
    expect(dup?.pets?.map((p) => p.name)).toContain('Rex');
  });

  it('[FR-048] approximate birth date', async () => {
    const res = await createPet(s, {
      name: 'Mina',
      species: 'cat',
      birthDate: { month: '2021-04', approximate: true },
    });
    expect(res.status).toBe(201);
    expect(res.body.pet.birthDate).toEqual({ month: '2021-04', approximate: true });
  });

  it('[FR-048] [NFR-034] a retried create with the same Idempotency-Key creates one pet', async () => {
    const key = idemKey(s, 'retry');
    const first = await createPet(s, { name: 'Retry', species: 'dog' }, key);
    const second = await createPet(s, { name: 'Retry', species: 'dog' }, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    expect(second.body.pet.petId).toBe(first.body.pet.petId);
    s.petIds.splice(s.petIds.lastIndexOf(second.body.pet.petId), 1); // registered twice
    const list = await api<{ items: { name: string }[] }>(s.rt, 'GET', '/v1/pets', {
      token: token(s),
    });
    reads.push(list.ms);
    expect(list.body.items.filter((p) => p.name === 'Retry')).toHaveLength(1);
  });

  it('[FR-058] [FR-051] a cat cannot carry a French category', async () => {
    const res = await createPet(s, { name: 'Chat', species: 'cat', frenchCategory: 'cat1' });
    expect(res.status).toBe(400);
    expect(normIssues((res.body as unknown as ErrBody).details?.issues)).toContainEqual({
      path: 'frenchCategory',
      code: 'not_applicable',
    });
  });

  it('[FR-056] [NFR-021] 15 MB declared: 413 PAYLOAD_TOO_LARGE with maxBytes', async () => {
    const res = await api<ErrBody>(s.rt, 'POST', `/v1/pets/${rexId}/photo/uploads`, {
      token: token(s),
      body: { contentType: 'image/jpeg', sizeBytes: 15 * 1024 * 1024 },
    });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(res.body.details?.maxBytes).toBe(10_485_760);
  });

  it('[FR-056] [NFR-021] bytes above the presigned POST size policy are refused by S3', async () => {
    const big = makeLargeFile();
    const up = await uploadBytes(s, rexId, big, 'image/png', 1_000_000);
    expect(up.postStatus).toBeGreaterThanOrEqual(400);
  });

  it('[FR-056] [NFR-012] JPEG with GPS: renditions carry no EXIF or GPS, staging object is gone', async () => {
    const out = await uploadAndWait(s, rexId, readFileSync(JPEG_GPS), 'image/jpeg');
    expect(out.status).toBe('ready');
    expect(out.photo).toBeDefined();
    for (const url of [out.photo?.thumbUrl, out.photo?.displayUrl, out.photo?.sourceUrl]) {
      if (url === undefined) continue;
      const bytes = await download(url);
      expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(hasMetadata(bytes)).toBe(false);
    }
    const profile = await getPet(s, rexId);
    expect(profile.body.photo?.photoId).toBe(out.photoId);
    const sub = s.user.user.sub ?? '';
    expect(
      await s3KeysUnder(s.rt, out.bucket, `uploads/${sub}/photos/${rexId}/${out.photoId}`),
    ).toEqual([]);
  });

  it.skipIf(!hasHeic)(
    '[FR-056] [NFR-012] HEIC with GPS: renditions carry no location, staging object is gone',
    async () => {
      const out = await uploadAndWait(s, rexId, readFileSync(HEIC), 'image/heic');
      expect(out.status).toBe('ready');
      for (const url of [out.photo?.thumbUrl, out.photo?.displayUrl, out.photo?.sourceUrl]) {
        if (url === undefined) continue;
        expect(hasMetadata(await download(url))).toBe(false);
      }
      const sub = s.user.user.sub ?? '';
      expect(
        await s3KeysUnder(s.rt, out.bucket, `uploads/${sub}/photos/${rexId}/${out.photoId}`),
      ).toEqual([]);
    },
  );

  it('[FR-056] [NFR-012] a PDF renamed .jpg is rejected as unsupported', async () => {
    const out = await uploadAndWait(
      s,
      rexId,
      readFileSync(fixture('pdf-renamed.jpg')),
      'image/jpeg',
    );
    expect(out.status).toBe('rejected');
    expect(out.reason).toBe('unsupported');
  });

  it('[FR-056] [NFR-012] EICAR uploaded as image/jpeg: rejected as infected and deleted', async () => {
    const before = (await getPet(s, rexId)).body.photo?.photoId;
    const out = await uploadAndWait(s, rexId, eicarBytes(), 'image/jpeg');
    expect(out.status).toBe('rejected');
    expect(out.reason).toBe('infected');
    const sub = s.user.user.sub ?? '';
    expect(
      await s3KeysUnder(s.rt, out.bucket, `uploads/${sub}/photos/${rexId}/${out.photoId}`),
    ).toEqual([]);
    expect((await getPet(s, rexId)).body.photo?.photoId).toBe(before);
  });

  it('[FR-056] a photo of an archived pet is discarded (pet_not_active)', async () => {
    const res = await createPet(s, { name: 'Photo-off', species: 'cat' });
    const petId = res.body.pet.petId;
    const up = await uploadBytes(s, petId, readFileSync(JPEG_GPS), 'image/jpeg');
    expect(up.postStatus).toBeLessThan(300);
    expect((await setStatus(s, petId, 'deceased')).status).toBe(200);
    const out = await waitForPhoto(s, petId, up.photoId, up.bucket);
    // Either the processor won the race before the status change (ready) or it discarded the photo.
    if (out.status === 'rejected') expect(out.reason).toBe('pet_not_active');
    expect(['ready', 'rejected']).toContain(out.status);
  });

  it(
    '[FR-057] [NFR-034] limit counts only active pets; at 20 active the next create is 409 LIMIT_REACHED',
    { timeout: 900_000 },
    async () => {
      const page = await api<{ items: { status: string }[]; limits: { maxActivePets: number } }>(
        s.rt,
        'GET',
        '/v1/pets',
        { token: token(s) },
      );
      const max = page.body.limits.maxActivePets;
      const active = page.body.items.filter((p) => p.status === 'active').length;
      await createManyPets(s, max - active, 'Fill'); // paced: dev table has 8 WCU
      const refused = await createPet(s, { name: 'Overflow', species: 'dog' });
      expect(refused.status).toBe(409);
      const err = refused.body as unknown as ErrBody;
      expect(err.code).toBe('LIMIT_REACHED');
      expect(err.details).toMatchObject({ limit: 'active_pets', max });
      // Archive three pets: 17 active; three more fit (20), then the next is refused.
      for (const id of s.petIds.slice(0, 3)) {
        expect((await setStatus(s, id, 'deceased')).status).toBe(200);
        await sleep(500);
      }
      await createManyPets(s, 3, 'Again');
      const again = await createPet(s, { name: 'Overflow2', species: 'dog' });
      expect(again.status).toBe(409);
      expect((again.body as unknown as ErrBody).code).toBe('LIMIT_REACHED');
    },
  );

  it('[NFR-001] p95 of reads and writes stays within the latency budget', () => {
    expect(p95(reads)).toBeLessThan(LATENCY_BUDGET_MS);
    expect(p95(writes)).toBeLessThan(LATENCY_BUDGET_MS * 2);
  });
});
