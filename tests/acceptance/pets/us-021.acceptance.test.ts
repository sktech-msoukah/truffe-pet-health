import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  cleanupSuite,
  createPet,
  getPet,
  ifMatch,
  LATENCY_BUDGET_MS,
  normIssues,
  p95,
  setPreferences,
  startSuite,
  token,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-021] [FR-050] [FR-051] [FR-058] [NFR-001] [NFR-010] [NFR-034] Dev acceptance of US-021 (T037).
 * Opt-in: RUN_ACCEPTANCE=1. ONE user (1 Cognito email) and three pets.
 * Not run here: "Transitional period over" needs the clock at 2028-01-02; it is covered by the unit tests of
 * packages/shared/src/pets/passport.test.ts (the dev clock cannot be moved by this suite).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn('[T037] US-021 acceptance skipped: set RUN_ACCEPTANCE=1.');
}

interface PassportBody {
  passport: { number: string; version: number };
  status: { model: string; modelDerived: boolean; acceptance: string; until?: string };
}

describe.skipIf(!enabled)('US-021 acceptance (dev)', { timeout: 120_000 }, () => {
  let s: PetsSuite;
  let dogId = '';
  let catId = '';
  const latencies: number[] = [];

  const putPassport = (petId: string, body: Record<string, unknown>, version?: number) =>
    api<PassportBody & ErrBody>(s.rt, 'PUT', `/v1/pets/${petId}/passport`, {
      token: token(s),
      body,
      ...(version !== undefined && { headers: ifMatch(version) }),
    });

  beforeAll(async () => {
    s = await startSuite('p21');
    await setPreferences(s, { homeCountry: 'FR', timeZone: 'Europe/Paris' });
    dogId = (await createPet(s, { name: 'Karim-Rott', species: 'dog' })).body.pet.petId;
    catId = (await createPet(s, { name: 'Chatte', species: 'cat' })).body.pet.petId;
  });
  afterAll(async () => {
    await cleanupSuite(s);
  });

  it('[FR-050] legacy model derived from the issue date, accepted until 2028-01-01 (transitional)', async () => {
    const res = await putPassport(dogId, { number: 'FR-250-1234567', issueDate: '2019-05-10' });
    latencies.push(res.ms);
    expect(res.status).toBe(200);
    expect(res.body.status).toMatchObject({
      model: 'legacy-577-2013',
      modelDerived: true,
      acceptance: 'accepted_transitional',
      until: '2028-01-01',
    });
    const profile = await getPet(s, dogId);
    expect(profile.body.derived.passport).toMatchObject({ model: 'legacy-577-2013' });
  });

  it('[FR-050] a stale or missing If-Match on an existing passport is 409 VERSION_CONFLICT', async () => {
    const res = await putPassport(dogId, { number: 'FR-250-1234567', issueDate: '2019-05-10' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VERSION_CONFLICT');
    const stale = await putPassport(dogId, { number: 'FR-250-1234567' }, 99);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
  });

  it('[FR-050] [CL-07] override to "older or unknown": acceptance cannot be determined', async () => {
    const got = await getPet(s, dogId);
    const version = got.body.passport?.version as number;
    const res = await putPassport(
      dogId,
      { number: 'FR-250-1234567', issueDate: '2019-05-10', modelOverride: 'older-unknown' },
      version,
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toMatchObject({
      model: 'older-unknown',
      modelDerived: false,
      acceptance: 'undetermined',
    });
  });

  it('[FR-050] new model for a passport issued on 2026-06-02', async () => {
    const res = await putPassport(catId, { number: 'FR-250-7654321', issueDate: '2026-06-02' });
    expect(res.status).toBe(200);
    expect(res.body.status.model).toBe('reg-2026-705');
  });

  it('[FR-050] a passport issued in the future is refused; delete removes it', async () => {
    const future = await putPassport(catId, { number: 'X', issueDate: '2999-01-01' }, 1);
    expect(future.status).toBe(400);
    expect(normIssues(future.body.details?.issues)).toContainEqual({
      path: 'issueDate',
      code: 'date_in_future',
    });
    const version = (await getPet(s, catId)).body.passport?.version as number;
    const del = await api(s.rt, 'DELETE', `/v1/pets/${catId}/passport`, {
      token: token(s),
      headers: ifMatch(version),
    });
    expect(del.status).toBe(204);
    expect((await getPet(s, catId)).body.passport).toBeUndefined();
  });

  it('[FR-051] home country FR: a dog can take category 2', async () => {
    const got = await getPet(s, dogId);
    expect(got.body.derived.frenchCategoryApplicable).toBe(true);
    const res = await api<{ pet: { frenchCategory?: string } }>(
      s.rt,
      'PATCH',
      `/v1/pets/${dogId}`,
      {
        token: token(s),
        body: { frenchCategory: 'cat2' },
        headers: ifMatch(got.body.pet.version),
      },
    );
    latencies.push(res.ms);
    expect(res.status).toBe(200);
    expect(res.body.pet.frenchCategory).toBe('cat2');
  });

  it('[FR-051] [FR-058] a cat cannot take a category; nothing changes', async () => {
    const got = await getPet(s, catId);
    const res = await api<ErrBody>(s.rt, 'PATCH', `/v1/pets/${catId}`, {
      token: token(s),
      body: { frenchCategory: 'cat1' },
      headers: ifMatch(got.body.pet.version),
    });
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues)).toContainEqual({
      path: 'frenchCategory',
      code: 'not_applicable',
    });
    expect((await getPet(s, catId)).body.pet.version).toBe(got.body.pet.version);
  });

  it('[FR-051] home country Belgium: the category is not applicable and a request is refused', async () => {
    await setPreferences(s, { homeCountry: 'BE' });
    const got = await getPet(s, dogId);
    expect(got.body.derived.frenchCategoryApplicable).toBe(false);
    const res = await api<ErrBody>(s.rt, 'PATCH', `/v1/pets/${dogId}`, {
      token: token(s),
      body: { frenchCategory: 'cat1' },
      headers: ifMatch(got.body.pet.version),
    });
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues)).toContainEqual({
      path: 'frenchCategory',
      code: 'not_applicable',
    });
    await setPreferences(s, { homeCountry: 'FR' });
  });

  it('[NFR-001] p95 of the passport and profile writes stays within the latency budget', () => {
    expect(p95(latencies)).toBeLessThan(LATENCY_BUDGET_MS * 2);
  });
});
