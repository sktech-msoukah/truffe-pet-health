// Depth suite T038, rabies part [US-051] [US-055] [FR-152] [FR-153] [FR-154] [FR-155] [FR-156] [FR-157] [FR-169] [FR-170]
// [FR-204] [NFR-004] [NFR-010]: the REAL `api-records` (rabies route, records, health status), `api-pets` (chip, birth date)
// and `api-reminders` (dashboard) handlers over ONE in-memory table (007 scenario world), the injected clock and a published
// `2026.1` effective 2026-04-22. Rex of the Background: a dog born 2025-10-01, chip implanted 2026-01-10.
//   every Gherkin date of US-051 through the real route; FR-157 correcting the chip, the birth date or a record changes the
//   next read; the dashboard card and the health status; 20 pets in <= 1 s with one failing pet isolated; cross-account 404.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { RabiesStatusSchema } from '@truffe-pet-health/shared/api/rules';
import { DashboardResponseSchema } from '@truffe-pet-health/shared/api/dashboard';
import { HealthStatusSchema } from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetRulesCaches } from '../rules/catalog.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import * as R from './rules-world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: R.RulesWorld;

beforeEach(() => {
  world = R.createRulesWorld(ddb, s3);
  R.seedPublished(world, [R.baseline('2026-10-01')]);
});
afterEach(() => {
  R.disposeRulesWorld();
  expectAllCommandsSafe(ddb);
});

const at = (iso: string): void => world.clock.set(new Date(iso));
const status = async (petId: string, date?: string, sub = R.OWNER): Promise<any> => {
  const res = await R.rabiesStatus(petId, date, sub);
  expect(res.statusCode).toBe(200);
  expect(RabiesStatusSchema.safeParse(res.body).success).toBe(true);
  return res.body;
};
const check = (s: any, code: string, vaccinationId?: string): any =>
  s.checks.find(
    (c: any) =>
      c.ruleCode === code && (vaccinationId === undefined || c.vaccinationId === vaccinationId),
  );

/** A second owner pet with its own chip and birth date (`seedExtraPet` + the chip route). */
async function otherPet(
  petId: string,
  birthDate: string,
  chipDate: string | null = '2026-01-10',
): Promise<void> {
  R.seedExtraPet(world, petId, { birthDate });
  expect((await R.putChip(petId, chipDate)).statusCode).toBe(200);
}

/** Rex's chip, as the Background says, through the 003 route. */
const withChip = async (): Promise<void> => {
  expect((await R.putChip(R.PET, '2026-01-10')).statusCode).toBe(200);
};

describe('[US-051] the Gherkin dates through the real route', () => {
  it('[FR-152] [FR-153] [FR-154] valid after the 21-day wait: not yet valid on 2026-03-21, valid with 92 days left on 2026-11-28, with the explanation', async () => {
    await withChip();
    const id = await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const early = await status(R.PET, '2026-03-21');
    expect(early).toMatchObject({
      status: 'not_yet_valid',
      validFrom: '2026-03-22',
      vaccinationId: id,
    });
    // The date is before every published version: the current one is used and labelled (CL-08).
    expect(early.rules).toMatchObject({ version: '2026.1', selection: 'current_fallback' });

    const valid = await status(R.PET, '2026-11-28');
    expect(valid).toMatchObject({
      status: 'valid',
      validFrom: '2026-03-22',
      validUntil: '2027-02-28',
      daysLeft: 92,
      missing: [],
      actions: [],
      toVerify: [],
      vaccinationId: id,
      rules: {
        packId: 'eu-internal',
        version: '2026.1',
        selection: 'effective',
        effectiveFrom: '2026-04-22',
      },
    });
    // The explanation: chip before vaccination, age, 21-day wait, identification (all passed), with the legal basis.
    for (const code of ['RULE-ID-1', 'RULE-RAB-1', 'RULE-RAB-2', 'RULE-RAB-3']) {
      expect(check(valid, code)).toMatchObject({ status: 'pass' });
    }
    expect(valid.rules.legalBasis.length).toBeGreaterThan(0);
    expect(valid.rules.legalBasis.every((b: any) => b.citations.length > 0)).toBe(true);
    // DISC-4 data: the oldest last-verified date, and no stale warning at 2 months.
    expect(valid.rules).toMatchObject({ lastVerifiedOn: '2026-10-01', stale: false });
    // The 12-week check is an age in weeks, not free text.
    expect(JSON.stringify(check(valid, 'RULE-RAB-2').params)).toMatch(/21|weeks|age/i);
  });

  it('[CL-06] [CL-10] expired with the end date, 0 days left on the last day, a chosen date, the range and the default date', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect(await status(R.PET, '2027-02-28')).toMatchObject({
      status: 'valid',
      daysLeft: 0,
      validUntil: '2027-02-28',
    });
    expect(await status(R.PET, '2027-03-01')).toMatchObject({
      status: 'expired',
      endedOn: '2027-02-28',
    });
    const chosen = await status(R.PET, '2027-03-10');
    expect(chosen).toMatchObject({
      status: 'expired',
      endedOn: '2027-02-28',
      rules: { version: '2026.1' },
    });

    // The date range: 2000-01-01 to today + 5 years, in the owner's zone (400 out_of_range, nothing else).
    for (const date of ['1999-12-31', '2031-12-27']) {
      const res = await R.rabiesStatus(R.PET, date);
      expect([date, res.statusCode, res.body.details?.issues?.[0]?.code]).toEqual([
        date,
        400,
        'out_of_range',
      ]);
    }
    expect((await R.rabiesStatus(R.PET, '2031-12-26')).statusCode).toBe(200);
    expect((await R.rabiesStatus(R.PET, '2000-01-01')).statusCode).toBe(200);
    expect((await R.rabiesStatus(R.PET, '2026-13-45')).statusCode).toBe(400);
    // Default: today in the owner's zone (Europe/Paris), 23:30 UTC is already the next day.
    at('2026-12-26T23:30:00.000Z');
    expect((await status(R.PET)).date).toBe('2026-12-27');
  });

  it('[FR-169] [BUG-T038-1] the spec dev scenario reads the status for 2099-12-31, but the route caps the date at today + 5 years', async () => {
    await withChip();
    const res = await R.rabiesStatus(R.PET, '2099-12-31');
    // CL-10 says 400 out_of_range above today + 5 years; spec US-055/US-068 dev notes and T042 read 2099-12-31 through `?date=`.
    expect([res.statusCode, res.body.details?.issues?.[0]?.code]).toEqual([400, 'out_of_range']);
  });

  it('[FR-153] vaccination before the chip: invalid (RULE-RAB-1), see the vet; a later valid vaccination after an invalid one counts and the first is listed "does not count"', async () => {
    await R.putChip(R.PET, '2026-03-05');
    const first = await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const invalid = await status(R.PET, '2026-11-28');
    expect(invalid).toMatchObject({ status: 'invalid', failedRule: 'RULE-RAB-1' });
    expect(invalid.actions).toContain('discuss_with_vet');
    expect(check(invalid, 'RULE-RAB-1', first)).toMatchObject({ status: 'fail', counts: false });

    // The chip was really implanted before: the owner corrects it (FR-157) and adds the proper vaccination.
    expect((await R.putChip(R.PET, '2026-01-10', 1)).statusCode).toBe(200);
    const early = await R.addRabies(R.PET, '2026-01-05', { validUntil: '2026-12-31' });
    const good = await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect(good).not.toBe(first);
    const later = await status(R.PET, '2026-11-28');
    expect(later).toMatchObject({
      status: 'valid',
      validUntil: '2027-02-28',
      daysLeft: 92,
      vaccinationId: good,
    });
    expect(check(later, 'RULE-RAB-1', early)).toMatchObject({ status: 'fail', counts: false });
  });

  it('[FR-153] too young at the vaccination: invalid (RULE-RAB-2); an approximate birth date shows the age check as "to verify"', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    // Mina was born 2026-01-01 and vaccinated on 2026-03-01 (59 days).
    await otherPet(R.PET2, '2026-01-01');
    await R.addRabies(R.PET2, '2026-03-01', { validUntil: '2027-02-28' });
    expect(await status(R.PET2, '2026-11-28')).toMatchObject({
      status: 'invalid',
      failedRule: 'RULE-RAB-2',
    });
    // "October 2025 (approximate)".
    const PET3 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BE';
    R.seedExtraPet(world, PET3, { birthDate: '2025-10', birthDateApproximate: true });
    await R.putChip(PET3, '2026-01-10');
    await R.addRabies(PET3, '2026-03-01', { validUntil: '2027-02-28' });
    const approx = await status(PET3, '2026-11-28');
    expect(approx.toVerify).toContain('RULE-RAB-2');
    expect(check(approx, 'RULE-RAB-2')).toMatchObject({ status: 'to_verify' });
  });

  it('[FR-153] a booster on time keeps validity with no waiting period; a late booster restarts the wait', async () => {
    at('2027-03-10T09:00:00.000Z');
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const onTime = await R.addRabies(R.PET, '2027-02-20', {
      validUntil: '2028-02-20',
      rabiesClassification: 'booster',
    });
    // 2027-02-20 is inside the validity of the first vaccination (it ended 2027-02-28): valid right away.
    const kept = await status(R.PET, '2027-02-21');
    expect(kept).toMatchObject({
      status: 'valid',
      validUntil: '2028-02-20',
      vaccinationId: onTime,
    });
    expect(kept.validFrom <= '2027-02-21').toBe(true);
    expect(kept.classification).toMatchObject({ value: 'booster' });

    // Mina's booster is only on 2027-03-05, after the end: "expired" then "not yet valid, valid from 2027-03-26".
    await otherPet(R.PET2, '2025-10-01');
    await R.addRabies(R.PET2, '2026-03-01', { validUntil: '2027-02-28' });
    await R.addRabies(R.PET2, '2027-03-05', {
      validUntil: '2028-03-05',
      rabiesClassification: 'booster',
    });
    expect(await status(R.PET2, '2027-03-01')).toMatchObject({
      status: 'expired',
      endedOn: '2027-02-28',
    });
    const restarted = await status(R.PET2, '2027-03-10');
    expect(restarted).toMatchObject({ status: 'not_yet_valid', validFrom: '2027-03-26' });
    // The owner said "booster", RULE-RAB-4 counts it as a new primary (CL-07).
    expect(restarted.classification).toMatchObject({ overriddenByRule: true });
    expect(await status(R.PET2, '2027-03-26')).toMatchObject({
      status: 'valid',
      validUntil: '2028-03-05',
    });
  });

  it('[FR-153] the vet-written valid-from differs from the computed one: both are shown, the later date is used', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28', validFrom: '2026-03-25' });
    const s = await status(R.PET, '2026-03-23');
    expect(s).toMatchObject({
      status: 'not_yet_valid',
      computedValidFrom: '2026-03-22',
      vetValidFrom: '2026-03-25',
      validFrom: '2026-03-25',
    });
    expect(await status(R.PET, '2026-03-25')).toMatchObject({ status: 'valid' });
  });

  it('[FR-155] no valid-until on the last vaccination: unknown, enter it from the passport, no duration is assumed', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01');
    const s = await status(R.PET, '2026-11-28');
    expect(s).toMatchObject({
      status: 'unknown',
      missing: ['valid_until'],
      actions: ['enter_valid_until'],
    });
    expect(s.validUntil).toBeUndefined();
    expect(s.daysLeft).toBeUndefined();
    expect(s.endedOn).toBeUndefined();
  });

  it('[CL-05] [CL-06] no identification, a tattoo after the cut-off, no vaccination', async () => {
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'unknown',
      missing: ['identification'],
      actions: ['add_identification'],
    });
    const tattoo = await R.pets('PUT', `/v1/pets/${R.PET}/identification`, {
      body: { type: 'tattoo', number: 'ABC123', date: '2012-05-01', legible: true },
    });
    expect(tattoo.statusCode).toBe(200);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'invalid',
      failedRule: 'RULE-ID-1',
    });
    // A pet without any rabies vaccination.
    await otherPet(R.PET2, '2025-10-01');
    expect(await status(R.PET2, '2026-11-28')).toMatchObject({
      status: 'unknown',
      actions: ['add_vaccination', 'import_passport'],
    });
  });

  it('[FR-153] [FR-063] the classification the owner set is shown as "set by you"', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-02-20', {
      rabiesClassification: 'primary_dose_1',
      validUntil: '2027-02-19',
    });
    const s = await status(R.PET, '2026-11-28');
    expect(s.classification).toMatchObject({ source: 'user' });
  });
});

describe('[FR-157] correcting a fact changes the very next read', () => {
  it('chip date, birth date, a record and the identification itself: each correction moves the status on the next call', async () => {
    await withChip();
    const rec = await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect(await status(R.PET, '2026-11-28')).toMatchObject({ status: 'valid' });

    // Chip date corrected to after the vaccination: invalid (RULE-RAB-1); corrected back: valid.
    expect((await R.putChip(R.PET, '2026-03-05', 1)).statusCode).toBe(200);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'invalid',
      failedRule: 'RULE-RAB-1',
    });
    expect((await R.putChip(R.PET, '2026-01-10', 2)).statusCode).toBe(200);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({ status: 'valid' });

    // The record: "valid until" corrected (PATCH, If-Match), the end date and the days left move.
    const patched = await R.records('PATCH', `/v1/pets/${R.PET}/records/${rec}`, {
      body: { category: 'vaccination', validUntil: '2027-05-31' },
      headers: R.ifMatch(1),
    });
    expect(patched.statusCode).toBe(200);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      validUntil: '2027-05-31',
      daysLeft: 184,
    });

    // The birth date corrected to a date that makes the animal too young at the vaccination.
    const born = await R.pets('PATCH', `/v1/pets/${R.PET}`, {
      body: { birthDate: { date: '2026-01-01' } },
      headers: R.ifMatch(3),
    });
    expect(born.statusCode).toBe(200);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'invalid',
      failedRule: 'RULE-RAB-2',
    });

    // The identification removed: unknown; the record removed: unknown with the vaccination actions.
    expect(
      (await R.pets('DELETE', `/v1/pets/${R.PET}/identification`, { headers: R.ifMatch(3) }))
        .statusCode,
    ).toBe(204);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'unknown',
      missing: ['identification'],
    });
  });

  it('deleting the rabies record leaves "no vaccination"', async () => {
    await withChip();
    const rec = await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const del = await R.records('DELETE', `/v1/pets/${R.PET}/records/${rec}`, {
      headers: R.ifMatch(1),
    });
    expect([204, 202]).toContain(del.statusCode);
    expect(await status(R.PET, '2026-11-28')).toMatchObject({
      status: 'unknown',
      actions: ['add_vaccination', 'import_passport'],
    });
  });
});

describe('[FR-154] [CL-11] the dashboard card and the health status', () => {
  it('Rex valid until 28/02/2027 on 2026-11-28: the card and the health status say so, with the rules version', async () => {
    at('2026-11-28T12:00:00.000Z');
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const dash = await R.reminders('GET', '/v1/dashboard');
    expect(dash.statusCode).toBe(200);
    const parsed = DashboardResponseSchema.parse(dash.body);
    expect(parsed.pets).toHaveLength(1);
    expect(parsed.pets[0]!.rabies).toMatchObject({
      status: 'valid',
      validUntil: '2027-02-28',
      daysLeft: 92,
      rulesVersion: '2026.1',
    });
    const health = await R.records('GET', `/v1/pets/${R.PET}/health-status`);
    expect(health.statusCode).toBe(200);
    expect(HealthStatusSchema.parse(health.body).rabies).toMatchObject({
      status: 'valid',
      validUntil: '2027-02-28',
      daysLeft: 92,
    });
    // A visitor with no pet sees none of it.
    const other = await R.reminders('GET', '/v1/dashboard', { sub: R.INTRUDER });
    expect(DashboardResponseSchema.parse(other.body).pets).toEqual([]);
  });

  it('nothing published, or a stored version that cannot be trusted: every card is "unknown", the dashboard still answers', async () => {
    at('2026-11-28T12:00:00.000Z');
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    resetRulesCaches(); // the record write above read (and cached) the rules for its classification
    world.table.put({
      ...world.table.get('RULES#eu-internal', 'VER#2026.0001')!,
      contentSha256: 'e'.repeat(64),
    });
    const corrupt = await R.reminders('GET', '/v1/dashboard');
    expect(corrupt.statusCode).toBe(200);
    expect(corrupt.body.pets[0].rabies).toMatchObject({ status: 'unknown' });
    expect(corrupt.body.pets[0].rabies.validUntil).toBeUndefined();
    world.table.rows.delete('RULES#eu-internal|CATALOG');
    world.clock.advance(11_000);
    const none = await R.reminders('GET', '/v1/dashboard');
    expect(none.statusCode).toBe(200);
    expect(none.body.pets[0].rabies).toMatchObject({ status: 'unknown' });
  });

  describe('[NFR-004] twenty pets', () => {
    const petId = (n: number): string => `01JDX5K8Q2N3V4W5X6YP${String(n).padStart(6, '0')}`;
    const recId = (n: number): string => `01JDX5K8Q2N3V4W5X6YR${String(n).padStart(6, '0')}`;

    /** Rex plus 19 pets, each with a chip and a rabies vaccination, as the dashboard reads them. */
    function twenty(): string[] {
      const ids = [R.PET];
      for (let n = 1; n < 20; n += 1) {
        const id = petId(n);
        ids.push(id);
        R.seedExtraPet(world, id, { birthDate: '2025-10-01' });
        world.table.put({
          PK: `PET#${id}`,
          SK: 'IDENT',
          type: 'microchip',
          date: '2026-01-10',
          number: '250268500000000',
        });
        world.table.put({
          PK: `PET#${id}`,
          SK: `REC#${recId(n)}`,
          LSI1SK: `REC#2026-03-01#${recId(n)}`,
          LSI2SK: `REC#vaccination#2026-03-01#${recId(n)}`,
          entityType: 'HealthRecord',
          category: 'vaccination',
          isRabies: true,
          recordId: recId(n),
          date: '2026-03-01',
          validUntil: '2027-02-28',
          version: 1,
        });
      }
      return ids;
    }

    it('one catalogue read, one content read, one BatchGetItem and one LSI2 query per pet; under a second of handler time', async () => {
      at('2026-11-28T12:00:00.000Z');
      await withChip();
      await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
      const ids = twenty();
      resetRulesCaches(); // creating the record above read (and cached) the rules for its classification
      const from = world.log.length;
      const t0 = performance.now();
      const res = await R.reminders('GET', '/v1/dashboard');
      const elapsed = performance.now() - t0;
      expect(res.statusCode).toBe(200);
      expect(elapsed).toBeLessThan(1_000);
      const parsed = DashboardResponseSchema.parse(res.body);
      expect(parsed.pets.map((p) => p.petId).sort()).toEqual([...ids].sort());
      for (const p of parsed.pets) {
        expect(p.rabies).toMatchObject({ status: 'valid', validUntil: '2027-02-28', daysLeft: 92 });
      }
      const log = world.log.slice(from);
      const gets = (sk: string) =>
        log.filter((c) => c.kind === 'Get' && String((c.input as any).Key?.SK).startsWith(sk));
      expect(gets('CATALOG')).toHaveLength(1);
      expect(gets('VER#')).toHaveLength(1);
      expect(log.filter((c) => c.kind === 'BatchGet')).toHaveLength(1);
      const lsi2 = log.filter((c) => c.kind === 'Query' && (c.input as any).IndexName === 'LSI2');
      expect(lsi2).toHaveLength(20);
      expect(R.writesSince(world, from)).toEqual([]);
    });

    it('one pet whose records cannot be read is "unknown", the other nineteen are computed, the dashboard is 200', async () => {
      at('2026-11-28T12:00:00.000Z');
      await withChip();
      await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
      const ids = twenty();
      const failing = ids[7]!;
      world.before(
        (c) =>
          c.kind === 'Query' &&
          (c.input as any).IndexName === 'LSI2' &&
          (c.input as any).ExpressionAttributeValues?.[':pk'] === `PET#${failing}`,
        () => {
          throw new Error('boom');
        },
      );
      const res = await R.reminders('GET', '/v1/dashboard');
      expect(res.statusCode).toBe(200);
      const slots = new Map(res.body.pets.map((p: any) => [p.petId, p.rabies]));
      expect(slots.get(failing)).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
      for (const id of ids.filter((i) => i !== failing)) {
        expect(slots.get(id)).toMatchObject({ status: 'valid', daysLeft: 92 });
      }
    });

    it('a pet with 150 rabies records is read in full (all pages, strongly consistent) and answered under a second', async () => {
      await withChip();
      for (let n = 1; n <= 150; n += 1) {
        const date = `2025-${String(1 + (n % 12)).padStart(2, '0')}-${String(1 + (n % 27)).padStart(2, '0')}`;
        world.table.put({
          PK: `PET#${R.PET}`,
          SK: `REC#${recId(n)}`,
          LSI1SK: `REC#${date}#${recId(n)}`,
          LSI2SK: `REC#vaccination#${date}#${recId(n)}`,
          entityType: 'HealthRecord',
          category: 'vaccination',
          isRabies: true,
          recordId: recId(n),
          date,
          version: 1,
        });
      }
      const from = world.log.length;
      const t0 = performance.now();
      const res = await R.rabiesStatus(R.PET, '2026-11-28');
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect(res.statusCode).toBe(200);
      expect(RabiesStatusSchema.safeParse(res.body).success).toBe(true);
      const queries = world.log.slice(from).filter((c) => c.kind === 'Query');
      expect(queries.length).toBeGreaterThanOrEqual(1);
      for (const q of queries) expect((q.input as any).ConsistentRead).toBe(true);
    });
  });
});

describe('[NFR-010] [CL-33] another user, or a pet that does not exist: the same 404, nothing leaks', () => {
  it('reads of the rabies status, the health status and the dashboard of another owner', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const other = await R.rabiesStatus(R.PET, '2026-11-28', R.INTRUDER);
    const missing = await R.rabiesStatus('01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ', '2026-11-28', R.INTRUDER);
    expect(other.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(other.body).toEqual(missing.body);
    expect(other.raw).not.toContain('2027-02-28');
    expect(
      (await R.records('GET', `/v1/pets/${R.PET}/health-status`, { sub: R.INTRUDER })).statusCode,
    ).toBe(404);
    // A staff member with rules rights is not an owner either: staff never read pet data.
    expect((await R.rabiesStatus(R.PET, '2026-11-28', R.EDITOR)).statusCode).toBe(404);
    // Nothing was written by the reads.
    const frozen = R.snapshot(world);
    await R.rabiesStatus(R.PET, '2026-11-28');
    await R.rabiesStatus(R.PET, '2026-11-28', R.INTRUDER);
    expect(R.snapshot(world)).toBe(frozen);
  });

  it('log hygiene: a read logs no pet fact, date of vaccination or name', async () => {
    await withChip();
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: unknown): boolean => {
      lines.push(String(chunk));
      return true;
    };
    try {
      await R.rabiesStatus(R.PET, '2026-11-28');
      await R.rabiesStatus(R.PET, '2026-11-28', R.INTRUDER);
    } finally {
      process.stdout.write = write;
    }
    const logged = lines.join('');
    for (const secret of ['2027-02-28', 'Rex', R.CHIP, R.OWNER])
      expect(logged).not.toContain(secret);
  });
});
