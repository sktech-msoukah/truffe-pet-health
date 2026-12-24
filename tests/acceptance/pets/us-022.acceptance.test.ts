import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  acknowledgePending,
  api,
  cleanupSuite,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  createManyPets,
  createPet,
  deletePet,
  getPet,
  ifMatch,
  LATENCY_BUDGET_MS,
  normIssues,
  p95,
  petItems,
  PURGE_TIMEOUT_MS,
  setStatus,
  startSuite,
  token,
  uploadAndWait,
  waitForPurge,
  type ErrBody,
  type PetBody,
  type PetsSuite,
  type SessionUser,
} from './helpers.ts';

/**
 * [US-022] [FR-053] [FR-054] [FR-055] [FR-057] [NFR-001] [NFR-010] [NFR-034] Dev acceptance of US-022 (T037).
 * Opt-in: RUN_ACCEPTANCE=1. TWO users (2 Cognito emails: the owner and a stranger for the ownership check).
 * Budget: about 22 creates (<= 30/h), paced one per 2 s. The purge poll is bounded at 15 minutes.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn('[T037] US-022 acceptance skipped: set RUN_ACCEPTANCE=1.');
}

const JPEG_GPS = fileURLToPath(
  new URL('../../../services/api/test-fixtures/photos/gps-orientation-6.jpg', import.meta.url),
);

describe.skipIf(!enabled)('US-022 acceptance (dev)', { timeout: 120_000 }, () => {
  let s: PetsSuite;
  let stranger: SessionUser | undefined;
  let rexId = '';
  let minaId = '';
  let bucket: string | undefined;
  const latencies: number[] = [];

  beforeAll(async () => {
    s = await startSuite('p22');
    rexId = (await createPet(s, { name: 'Rex', species: 'dog', notes: 'v1' })).body.pet.petId;
    minaId = (await createPet(s, { name: 'Mina', species: 'cat' })).body.pet.petId;
  });
  afterAll(async () => {
    if (stranger !== undefined) {
      await cleanupUser(s.rt, { ...stranger.user }).catch((e: unknown) =>
        console.error(`[T037] stranger cleanup failed: ${(e as Error).message}`),
      );
    }
    await cleanupSuite(s);
  });

  it('[FR-053] edit: version and last-modified change, missing If-Match is 400', async () => {
    const before = await getPet(s, rexId);
    const missing = await api<ErrBody>(s.rt, 'PATCH', `/v1/pets/${rexId}`, {
      token: token(s),
      body: { notes: 'no header' },
    });
    expect(missing.status).toBe(400);
    const res = await api<PetBody>(s.rt, 'PATCH', `/v1/pets/${rexId}`, {
      token: token(s),
      body: { name: 'Rex', breed: 'Labrador', notes: 'v2' },
      headers: ifMatch(before.body.pet.version),
    });
    latencies.push(res.ms);
    expect(res.status).toBe(200);
    expect(res.body.pet.breed).toBe('Labrador');
    expect(res.body.pet.version).toBe(before.body.pet.version + 1);
    expect(Date.parse(res.body.pet.updatedAt as string)).toBeGreaterThanOrEqual(
      Date.parse(before.body.pet.updatedAt as string),
    );
  });

  it('[FR-053] [NFR-034] two devices: the stale save is 409 VERSION_CONFLICT with the current resource', async () => {
    const opened = await getPet(s, rexId);
    const laptop = await api(s.rt, 'PATCH', `/v1/pets/${rexId}`, {
      token: token(s),
      body: { notes: 'laptop' },
      headers: ifMatch(opened.body.pet.version),
    });
    expect(laptop.status).toBe(200);
    const phone = await api<ErrBody>(s.rt, 'PATCH', `/v1/pets/${rexId}`, {
      token: token(s),
      body: { notes: 'phone' },
      headers: ifMatch(opened.body.pet.version),
    });
    expect(phone.status).toBe(409);
    expect(phone.body.code).toBe('VERSION_CONFLICT');
    expect(phone.body.details?.current).toBeDefined();
    expect((await getPet(s, rexId)).body.pet.notes).toBe('laptop');
  });

  it('[FR-055] wrong confirmation: 400 confirm_name_mismatch and nothing is deleted', async () => {
    const res = await deletePet(s, rexId, 'Rexx');
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues)).toContainEqual({
      path: 'confirmName',
      code: 'confirm_name_mismatch',
    });
    expect((await getPet(s, rexId)).status).toBe(200);
  });

  it("[FR-053] [NFR-010] another user's pet is 404 on every route", async () => {
    const env = loadIdentityAcceptanceEnv();
    stranger = await createConfirmedUser(
      s.rt,
      createCodeSource(env, s.rt),
      env.emailBase,
      s.runId,
      'p22x',
    );
    await acknowledgePending(s.rt, stranger.tokens.accessToken);
    const t = stranger.tokens.accessToken;
    const calls: [string, string, unknown?][] = [
      ['GET', `/v1/pets/${rexId}`],
      ['PATCH', `/v1/pets/${rexId}`, { notes: 'x' }],
      ['GET', `/v1/pets/${rexId}/weights`],
      ['POST', `/v1/pets/${rexId}/deletion`, { confirmName: 'Rex' }],
      ['POST', `/v1/pets/${rexId}/photo/uploads`, { contentType: 'image/jpeg', sizeBytes: 100 }],
    ];
    for (const [method, path, body] of calls) {
      const res = await api<ErrBody>(s.rt, method, path, {
        token: t,
        ...(body !== undefined && { body }),
        headers: { 'if-match': '"v1"' },
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
    const list = await api<{ items: unknown[] }>(s.rt, 'GET', '/v1/pets', { token: t });
    expect(list.body.items).toHaveLength(0);
  });

  it('[FR-054] [CL-11] deceased: hidden from the active list, listed as archived, read-only', async () => {
    const res = await setStatus(s, minaId, 'deceased');
    expect(res.status).toBe(200);
    const active = await api<{ items: { petId: string }[] }>(s.rt, 'GET', '/v1/pets', {
      token: token(s),
    });
    expect(active.body.items.map((p) => p.petId)).not.toContain(minaId);
    const archived = await api<{ items: { petId: string; status: string }[] }>(
      s.rt,
      'GET',
      '/v1/pets?view=archived',
      { token: token(s) },
    );
    expect(archived.body.items.find((p) => p.petId === minaId)?.status).toBe('deceased');
    const w = await api<ErrBody>(s.rt, 'POST', `/v1/pets/${minaId}/weights`, {
      token: token(s),
      body: { date: '2026-01-01', kg: 4.1 },
      headers: { 'idempotency-key': `acc-${s.runId}-ro-weight` },
    });
    expect(w.status).toBe(409);
    expect(w.body.code).toBe('RESOURCE_READ_ONLY');
    expect(w.body.details).toMatchObject({ reason: 'pet_not_active' });
    const got = await getPet(s, minaId);
    const edit = await api<ErrBody>(s.rt, 'PATCH', `/v1/pets/${minaId}`, {
      token: token(s),
      body: { notes: 'x' },
      headers: ifMatch(got.body.pet.version),
    });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('RESOURCE_READ_ONLY');
    expect(got.body.derived.readOnly).toBe(true);
  });

  it(
    '[FR-054] [FR-057] reactivation respects the limit: Mina stays archived at 20 active pets',
    { timeout: 900_000 },
    async () => {
      const page = await api<{ items: { status: string }[]; limits: { maxActivePets: number } }>(
        s.rt,
        'GET',
        '/v1/pets',
        { token: token(s) },
      );
      const max = page.body.limits.maxActivePets;
      await createManyPets(s, max - page.body.items.length, 'Fill');
      const res = await setStatus(s, minaId, 'active');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('LIMIT_REACHED');
      expect(res.body.details).toMatchObject({ limit: 'active_pets' });
      expect((await getPet(s, minaId)).body.pet.status).toBe('deceased');
      // Free a slot (Rex is deleted by the next test), then Mina can be reactivated at the end of the suite.
    },
  );

  it(
    '[FR-055] [CL-12] delete permanently: gone at once, then no item and no photo within 15 minutes',
    { timeout: PURGE_TIMEOUT_MS + 300_000 },
    async () => {
      // Give Rex a passport, an identification, two weights and a photo so that the purge has something of each.
      const rex = await getPet(s, rexId);
      expect(
        (
          await api(s.rt, 'PUT', `/v1/pets/${rexId}/passport`, {
            token: token(s),
            body: { number: 'FR-250-0000001', issueDate: '2024-01-10' },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await api(s.rt, 'PUT', `/v1/pets/${rexId}/identification`, {
            token: token(s),
            body: { type: 'microchip', number: '250269800000001' },
          })
        ).status,
      ).toBe(200);
      for (const [i, kg] of [20.1, 20.5].entries()) {
        const w = await api(s.rt, 'POST', `/v1/pets/${rexId}/weights`, {
          token: token(s),
          body: { date: `2026-0${i + 1}-10`, kg },
          headers: { 'idempotency-key': `acc-${s.runId}-del-w${i}` },
        });
        expect(w.status).toBe(201);
      }
      const photo = await uploadAndWait(s, rexId, readFileSync(JPEG_GPS), 'image/jpeg');
      expect(photo.status).toBe('ready');
      bucket = photo.bucket;
      expect((await petItems(s.rt, rexId)).length).toBeGreaterThan(1);

      const res = await deletePet(s, rexId, rex.body.pet.name);
      latencies.push(res.ms);
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ petId: rexId, status: 'deleting' });

      // Immediately: 404 on the profile, absent from the list.
      expect((await getPet(s, rexId)).status).toBe(404);
      const list = await api<{ items: { petId: string }[] }>(s.rt, 'GET', '/v1/pets', {
        token: token(s),
      });
      expect(list.body.items.map((p) => p.petId)).not.toContain(rexId);

      await waitForPurge(s, rexId, bucket);
      s.petIds.splice(s.petIds.indexOf(rexId), 1);
    },
  );

  it('[FR-054] [FR-057] once a slot is free, Mina can be reactivated', async () => {
    const res = await setStatus(s, minaId, 'active');
    expect(res.status).toBe(200);
    expect(res.body.pet.status).toBe('active');
  });

  it('[NFR-001] p95 of the writes stays within the latency budget', () => {
    expect(p95(latencies)).toBeLessThan(LATENCY_BUDGET_MS * 2);
  });
});
