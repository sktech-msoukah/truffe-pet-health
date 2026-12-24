import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  cleanupSuite,
  createPet,
  idemKey,
  ifMatch,
  issuePath,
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
 * [US-023] [FR-059] [FR-060] [FR-061] [NFR-001] [NFR-010] [NFR-034] Dev acceptance of US-023 (T037).
 * Opt-in: RUN_ACCEPTANCE=1. ONE user (1 Cognito email), one pet. Budget: < 120 weight writes/h (about 16 here).
 * Not run here: the 1000-entry limit (rate limit 120/h makes it impractical on dev; covered by unit tests) and the
 * decimal comma, which is a client formatting concern (covered by the web component tests and Playwright, T036).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn('[T037] US-023 acceptance skipped: set RUN_ACCEPTANCE=1.');
}

interface Entry {
  weightId: string;
  date: string;
  kg: number;
  version: number;
}
interface WeightList {
  items: Entry[];
  count: number;
  max: number;
  readOnly: boolean;
}

describe.skipIf(!enabled)('US-023 acceptance (dev)', { timeout: 120_000 }, () => {
  let s: PetsSuite;
  let petId = '';
  const reads: number[] = [];
  const writes: number[] = [];

  const add = (body: Record<string, unknown>, key = idemKey(s, 'w')) =>
    api<Entry & ErrBody>(s.rt, 'POST', `/v1/pets/${petId}/weights`, {
      token: token(s),
      body,
      headers: { 'idempotency-key': key },
    });
  const list = async (query = ''): Promise<WeightList> => {
    const res = await api<WeightList>(s.rt, 'GET', `/v1/pets/${petId}/weights${query}`, {
      token: token(s),
    });
    reads.push(res.ms);
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    s = await startSuite('p23');
    await setPreferences(s, { timeZone: 'Europe/Paris' });
    petId = (await createPet(s, { name: 'Rex', species: 'dog' })).body.pet.petId;
  });
  afterAll(async () => {
    await cleanupSuite(s);
  });

  it('[FR-059] add 23.4 kg on 2026-11-20: it appears in the log', async () => {
    const res = await add({ date: '2026-11-20', kg: 23.4, note: 'check-up' });
    writes.push(res.ms);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ date: '2026-11-20', kg: 23.4, version: 1 });
    const log = await list();
    expect(log.items.map((e) => e.kg)).toContain(23.4);
    expect(log.readOnly).toBe(false);
  });

  it('[FR-059] 0 kg, 200 kg, a future date and 23.45 kg are rejected with their issue codes', async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ date: '2026-11-01', kg: 0 }, 'kg', ''],
      [{ date: '2026-11-01', kg: 200 }, 'kg', ''],
      [{ date: '2999-01-01', kg: 10 }, 'date', 'date_in_future'],
      [{ date: '2026-11-01', kg: 23.45 }, 'kg', 'one_decimal_max'],
    ];
    for (const [body, path, code] of cases) {
      const res = await add(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      const issues = res.body.details?.issues ?? [];
      if (code === '') expect(issues.map(issuePath)).toContain(path);
      else expect(normIssues(issues)).toContainEqual({ path, code });
    }
  });

  it('[FR-059] [NFR-034] a retried add with the same Idempotency-Key does not duplicate', async () => {
    const key = idemKey(s, 'dup');
    const before = (await list()).count;
    const first = await add({ date: '2026-10-01', kg: 22.9 }, key);
    const second = await add({ date: '2026-10-01', kg: 22.9 }, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    expect(second.body.weightId).toBe(first.body.weightId);
    expect((await list()).count).toBe(before + 1);
  });

  it('[FR-060] [FR-061] six entries over a year: ranges are filtered and ordered oldest first', async () => {
    const dates = ['2025-12-24', '2026-02-10', '2026-04-15', '2026-06-20'];
    for (const [i, date] of dates.entries()) {
      expect((await add({ date, kg: 20 + i * 0.5 })).status).toBe(201);
    }
    const all = await list();
    expect(all.count).toBe(6);
    expect(all.items.map((e) => e.date)).toEqual([...all.items.map((e) => e.date)].sort());
    const range = await list('?from=2026-03-01&to=2026-12-31');
    expect(range.items.every((e) => e.date >= '2026-03-01')).toBe(true);
    expect(range.items).toHaveLength(4);
    expect(range.count).toBe(6); // count is the total of the pet, whatever the range
    const bad = await api<ErrBody>(
      s.rt,
      'GET',
      `/v1/pets/${petId}/weights?from=2026-12-31&to=2026-01-01`,
      {
        token: token(s),
      },
    );
    expect(bad.status).toBe(400);
  });

  it("[FR-059] [CL-14] a date that is already 'today' in Pacific/Auckland is accepted", async () => {
    await setPreferences(s, { timeZone: 'Pacific/Auckland' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(
      new Date(),
    );
    const res = await add({ date: today, kg: 21.2 });
    expect(res.status).toBe(201);
    expect(res.body.date).toBe(today);
    await setPreferences(s, { timeZone: 'Europe/Paris' });
  });

  it('[FR-059] [CL-14] edit to 23.6 kg then delete: the log reflects each change', async () => {
    const entry = (await list()).items.find((e) => e.kg === 23.4);
    expect(entry).toBeDefined();
    const put = await api<Entry & ErrBody>(
      s.rt,
      'PUT',
      `/v1/pets/${petId}/weights/${entry?.weightId}`,
      {
        token: token(s),
        body: { date: entry?.date, kg: 23.6 },
        headers: ifMatch(entry?.version ?? 1),
      },
    );
    writes.push(put.ms);
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ kg: 23.6, version: 2 });
    const stale = await api<ErrBody>(s.rt, 'PUT', `/v1/pets/${petId}/weights/${entry?.weightId}`, {
      token: token(s),
      body: { date: entry?.date, kg: 23.7 },
      headers: ifMatch(1),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect((await list()).items.map((e) => e.kg)).toContain(23.6);

    const del = await api(s.rt, 'DELETE', `/v1/pets/${petId}/weights/${entry?.weightId}`, {
      token: token(s),
      headers: ifMatch(2),
    });
    writes.push(del.ms);
    expect(del.status).toBe(204);
    expect((await list()).items.map((e) => e.weightId)).not.toContain(entry?.weightId);
  });

  it('[NFR-010] an unknown weight id is 404', async () => {
    const res = await api<ErrBody>(s.rt, 'DELETE', `/v1/pets/${petId}/weights/${'0'.repeat(26)}`, {
      token: token(s),
      headers: ifMatch(1),
    });
    expect(res.status).toBe(404);
  });

  it('[NFR-001] p95 of reads and writes stays within the latency budget', () => {
    expect(p95(reads)).toBeLessThan(LATENCY_BUDGET_MS);
    expect(p95(writes)).toBeLessThan(LATENCY_BUDGET_MS * 2);
  });
});
