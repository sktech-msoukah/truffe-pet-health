// Depth suite T038, editor part [US-051] [US-055] [US-068] [US-069] [FR-157] [FR-169] [FR-170] [FR-200] [FR-201] [FR-202]
// [FR-203] [FR-204] [FR-205] [NFR-004] [NFR-010] [NFR-013] [NFR-014]: the REAL `api-rules`, `api-records`, `api-reminders`
// handlers and the `rules-staleness-job` over ONE in-memory table (007 scenario world, rules transactions evaluated for real),
// the injected clock and a fake Cognito (staff groups). Never AWS.
//   US-068 create draft -> edit -> run -> publish (refused, then accepted with a justification) -> the status of a pet changes
//   for a date after the new effective date and not before (SC-009-004); every write path on a published item refused
//   (SC-009-003); every publication gate (SC-009-005); FR-203 verify -> DISC-4 date and stale flag move; FR-205 staleness job
//   (6 months, dedupe, a second rule); cross-role 404 on the 8 admin routes; the data-model invariants 1 to 11.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped response bodies and in-memory table rows of the scenario helpers */
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { runReferenceCases } from '@truffe-pet-health/rules-engine';
import {
  PublicRulesSchema,
  RulesOverviewSchema,
  RulesVersionViewSchema,
  RunResultSchema,
} from '@truffe-pet-health/shared/api/rules';
import { RulesVersionContentSchema, canonicalJson } from '@truffe-pet-health/shared/rules/version';
import { mockClient } from 'aws-sdk-client-mock';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { resetRulesCaches } from '../rules/catalog.ts';
import { bundledReferenceCases } from '../rules/reference-cases.ts';
import { runStalenessJob } from '../rules/staleness-job.ts';
import { catalogItem } from '../rules/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import * as D from './depth-world.ts';
import * as R from './rules-world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: R.RulesWorld;

beforeEach(() => {
  world = R.createRulesWorld(ddb, s3);
});
afterEach(() => {
  R.disposeRulesWorld();
  expectAllCommandsSafe(ddb);
});

const JUSTIFICATION = 'The waiting period of 30 days is intentional for the 2027 reform';
const DRAFTS = '/v1/admin/rules/drafts';
const draftPath = (v: string): string => `${DRAFTS}/${v}`;
const runsPath = (v: string): string => `${DRAFTS}/${v}/runs`;
const publishPath = (v: string): string => `${DRAFTS}/${v}/publish`;
const versionPath = (v: string): string => `/v1/admin/rules/versions/${v}`;
const verifyPath = (v: string): string => `/v1/admin/rules/versions/${v}/verifications`;
const at = (iso: string): void => world.clock.set(new Date(iso));

/** Rex of the US-051 Background with the baseline version published, the clock at `today`. */
async function setup(today: string, verified = '2027-05-01'): Promise<void> {
  R.seedPublished(world, [R.baseline(verified)]);
  expect((await R.putChip(R.PET, '2026-01-10')).statusCode).toBe(200);
  at(today);
}

const baseContent = () =>
  RulesVersionContentSchema.parse(
    JSON.parse(gunzipSync(R.baseline('2027-05-01').item.contentGz as Buffer).toString()),
  );
const reason = (res: R.Reply): unknown => res.body?.details?.reason;
const issues = (res: R.Reply): { path: unknown[]; code: string }[] =>
  res.body?.details?.issues ?? [];

/** `POST /drafts` (201): the id, the row version and the content of the new draft. */
async function openDraft(
  body: unknown = {},
  sub = R.EDITOR,
): Promise<{ id: string; row: number; content: any }> {
  const res = await R.rules('POST', DRAFTS, { sub, body });
  expect(res.statusCode).toBe(201);
  const view = RulesVersionViewSchema.parse(res.body);
  expect(res.headers.etag).toBe(`"v${String(view.rowVersion)}"`);
  return { id: view.version, row: view.rowVersion, content: structuredClone(res.body.content) };
}

/** `PUT /drafts/{v}` with `mutate` applied to the content; returns the reply. */
async function saveDraft(
  id: string,
  row: number,
  content: any,
  mutate: (c: any) => void,
  sub = R.EDITOR,
): Promise<R.Reply> {
  const next = structuredClone(content);
  mutate(next);
  return R.rules('PUT', draftPath(id), { sub, body: { content: next }, headers: R.ifMatch(row) });
}

const runCases = async (id: string, sub = R.EDITOR): Promise<any> => {
  const res = await R.rules('POST', runsPath(id), { sub });
  expect(res.statusCode).toBe(201);
  return RunResultSchema.parse(res.body);
};

const publish = (id: string, row: number, runId: string, justification?: string, sub = R.EDITOR) =>
  R.rules('POST', publishPath(id), {
    sub,
    body: { runId, ...(justification !== undefined && { justification }) },
    headers: R.ifMatch(row),
  });

/** The catalogue item and a stored version, as the table holds them. */
const catalog = (): Record<string, any> => world.table.get('RULES#eu-internal', 'CATALOG')!;
const ver = (sortKey: string): Record<string, any> | undefined =>
  world.table.get('RULES#eu-internal', `VER#${sortKey}`);
const rulesRows = (): Record<string, any>[] =>
  [...world.table.rows.values()].filter((r) => String(r.PK).startsWith('RULES#'));

// ---------------------------------------------------------------------------

describe('[US-068] [FR-200] [FR-201] [FR-204] [SC-009-004] the editor flow end to end', () => {
  it('create -> edit -> run -> publish refused -> publish accepted: a status changes after the new effective date and not before', async () => {
    await setup('2027-06-25');
    // Rex: the primary vaccination of 2026-03-01 (ended 2027-02-28) and a new primary one on 2027-06-20.
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    await R.addRabies(R.PET, '2027-06-20', { validUntil: '2028-06-19' });
    const before = await R.rabiesStatus(R.PET, '2027-07-12');
    expect(before.body).toMatchObject({
      status: 'valid',
      validFrom: '2027-07-11',
      rules: { version: '2026.1', selection: 'effective' },
    });

    // Draft and edit: a draft is not visible to users (FR-200, CL-15).
    const draft = await openDraft();
    expect(draft.id).toBe('2027.1');
    expect(draft.row).toBe(1);
    const edited = await saveDraft(draft.id, draft.row, draft.content, (c) => {
      c.effectiveFrom = '2027-06-01';
      c.rules['RULE-RAB-3'].params.waitingDays = 30;
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.body.rowVersion).toBe(2);
    const pub = PublicRulesSchema.parse((await R.publicRules({ lang: 'en' })).body);
    expect(pub).toMatchObject({ status: 'published', current: { version: '2026.1' } });
    expect((pub as any).upcoming).toBeUndefined();
    expect((await R.rabiesStatus(R.PET, '2027-07-12')).body).toMatchObject({ status: 'valid' });

    // Run (synchronous, stored): the counts equal the local engine run on the same content.
    const run = await runCases(draft.id);
    const local = runReferenceCases(
      RulesVersionContentSchema.parse(edited.body.content),
      bundledReferenceCases(),
      baseContent(),
    );
    expect({
      total: run.total,
      passed: run.passed,
      failed: run.failed,
      differs: run.differs,
    }).toEqual({
      total: local.total,
      passed: local.passed,
      failed: local.failed,
      differs: local.differs,
    });
    expect(run.passed + run.failed).toBe(run.total);
    expect(run.failed).toBeGreaterThan(0);
    expect(run.differs).toBeGreaterThan(0);
    expect(run.comparedWith).toBe('2026.1');
    expect(ver('2027.0001')!.latestRun).toMatchObject({ runId: run.runId, failed: run.failed });

    // Publish: refused without a justification, nothing written; refused when too short.
    const frozen = R.snapshot(world);
    const noJust = await publish(draft.id, 2, run.runId);
    expect(noJust.statusCode).toBe(400);
    expect(issues(noJust)).toEqual([
      { path: ['body', 'justification'], code: 'justification_required' },
    ]);
    const short = await publish(draft.id, 2, run.runId, 'too short');
    expect(short.statusCode).toBe(400);
    expect(R.snapshot(world)).toBe(frozen);
    // Accepted with a justification, recorded in the audit log only.
    const done = await publish(draft.id, 2, run.runId, JUSTIFICATION);
    expect(done.statusCode).toBe(200);
    expect(RulesVersionViewSchema.parse(done.body)).toMatchObject({
      version: '2027.1',
      status: 'published',
      state: 'in_force',
      withFailures: true,
      justification: JUSTIFICATION,
      publishedByName: R.EDITOR_NAME,
    });
    const published = R.audits(world, 'rules.version_published');
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      actorId: R.EDITOR,
      targetType: 'rules',
      targetId: 'eu-internal/2027.1',
    });
    expect(JSON.stringify(published[0])).toContain(JUSTIFICATION);

    // After: the date after the new effective date uses 2027.1 (30 days), the date before keeps 2026.1.
    const after = await R.rabiesStatus(R.PET, '2027-07-12');
    expect(after.body).toMatchObject({
      status: 'not_yet_valid',
      validFrom: '2027-07-20',
      rules: { version: '2027.1', selection: 'effective' },
    });
    expect((await R.rabiesStatus(R.PET, '2027-07-10')).body.rules.version).toBe('2027.1');
    expect((await R.rabiesStatus(R.PET, '2027-01-10')).body).toMatchObject({
      status: 'valid',
      rules: { version: '2026.1' },
    });
    expect((await R.rabiesStatus(R.PET, '2027-05-31')).body.rules.version).toBe('2026.1');
    // The public page now names 2027.1 (no editor name, no justification, no sub).
    const page = await R.publicRules({ lang: 'fr' });
    expect(PublicRulesSchema.parse(page.body)).toMatchObject({ current: { version: '2027.1' } });
    for (const secret of [R.EDITOR_NAME, R.EDITOR, JUSTIFICATION]) {
      expect(page.raw).not.toContain(secret);
      expect(after.raw).not.toContain(secret);
    }
    // History: both versions, the new one flagged `withFailures`.
    const overview = RulesOverviewSchema.parse((await R.rules('GET', '/v1/admin/rules')).body);
    expect(overview.current).toBe('2027.1');
    expect(overview.draft).toBeNull();
    expect(overview.versions.map((v) => [v.version, v.state, v.withFailures])).toEqual([
      ['2027.1', 'in_force', true],
      ['2026.1', 'superseded', false],
    ]);
  });

  it('[FR-204] a version scheduled for later: the current one stays in force and the new one is picked for its dates', async () => {
    await setup('2026-12-26', '2026-10-01');
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    const draft = await openDraft();
    const saved = await saveDraft(draft.id, draft.row, draft.content, (c) => {
      c.effectiveFrom = '2028-01-01';
    });
    expect(saved.statusCode).toBe(200);
    const run = await runCases(draft.id);
    expect(run).toMatchObject({ failed: 0, differs: 0 });
    // No failure: no justification needed, and none is stored.
    const done = await publish(draft.id, 2, run.runId);
    expect(done.statusCode).toBe(200);
    expect(done.body).toMatchObject({ state: 'scheduled', withFailures: false });
    expect(done.body.justification).toBeUndefined();
    expect(ver('2026.0002')!.justification).toBeUndefined();
    // Today still uses 2026.1; a date after 2028-01-01 uses the new one (inside the 5-year window).
    expect((await R.rabiesStatus(R.PET)).body.rules.version).toBe('2026.1');
    expect((await R.rabiesStatus(R.PET, '2028-02-01')).body.rules).toMatchObject({
      version: '2026.2',
      selection: 'effective',
    });
    const page = PublicRulesSchema.parse((await R.publicRules()).body) as any;
    expect(page.current.version).toBe('2026.1');
    expect(page.upcoming.version).toBe('2026.2');
  });

  it('[FR-204] [FR-157] Rex status for 2099-12-31 used 2026.1; a version effective 2099-12-31 is published; the next read uses it (clock in 2095, cap today + 5 years)', async () => {
    await setup('2095-06-01', '2095-05-01');
    await R.addRabies(R.PET, '2095-05-01', { validUntil: '2096-04-30' });
    const before = await R.rabiesStatus(R.PET, '2099-12-31');
    expect(before.statusCode).toBe(200);
    expect(before.body.rules).toMatchObject({ version: '2026.1' });
    const draft = await openDraft();
    const saved = await saveDraft(draft.id, draft.row, draft.content, (c) => {
      c.effectiveFrom = '2099-12-31';
    });
    expect(saved.statusCode).toBe(200);
    const run = await runCases(draft.id);
    const done = await publish(draft.id, 2, run.runId, run.failed > 0 ? JUSTIFICATION : undefined);
    expect(done.statusCode).toBe(200);
    expect(done.body).toMatchObject({ state: 'scheduled' });
    // Within 10 seconds of the publication.
    world.clock.advance(5_000);
    const after = await R.rabiesStatus(R.PET, '2099-12-31');
    expect(after.body.rules).toMatchObject({ version: '2095.1', selection: 'effective' });
    expect((await R.rabiesStatus(R.PET)).body.rules.version).toBe('2026.1');
  });

  it('[CL-08] [FR-169] a date before every version uses the current one, labelled as such; nothing published is "unknown"', async () => {
    await setup('2026-12-26', '2026-10-01');
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect((await R.rabiesStatus(R.PET, '2026-03-21')).body.rules).toMatchObject({
      version: '2026.1',
      selection: 'current_fallback',
    });
    // Nothing published: unknown, no validity computed, rules null.
    world.table.rows.delete('RULES#eu-internal|CATALOG');
    resetRulesCaches();
    const none = await R.rabiesStatus(R.PET, '2026-11-28');
    expect(none.statusCode).toBe(200);
    expect(none.body).toMatchObject({ status: 'unknown', rules: null });
    expect(none.body.validUntil).toBeUndefined();
    expect(none.body.missing).toContain('rules_unavailable');
  });

  it('[CL-14] a version whose stored content cannot be trusted: unknown / rules_unavailable, never a guess', async () => {
    await setup('2026-12-26', '2026-10-01');
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    // The item no longer matches the catalogue checksum (corruption or a partial deploy).
    const item = ver('2026.0001')!;
    world.table.put({ ...item, contentSha256: 'f'.repeat(64) });
    resetRulesCaches();
    const res = await R.rabiesStatus(R.PET, '2026-11-28');
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: 'unknown', rules: null });
    expect(res.body.missing).toContain('rules_unavailable');
    expect(res.body.validUntil).toBeUndefined();
  });

  it('[CL-14] [FR-204] a publication made by another container is visible to the next read after the 10 s catalogue cache', async () => {
    await setup('2026-12-26', '2026-10-01');
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect((await R.rabiesStatus(R.PET, '2030-02-01')).body.rules.version).toBe('2026.1');
    // Another container publishes 2030.1 effective 2030-01-01 (written straight to the table: this container's cache is stale).
    const next = R.makeVersion('2030.1', '2030-01-01', R.verifiedContent('2026-12-01'));
    world.table.put(next.item);
    world.table.put(catalogItem([R.baseline('2026-10-01'), next], { catalogVersion: 4 }));
    expect((await R.rabiesStatus(R.PET, '2030-02-01')).body.rules.version).toBe('2026.1');
    world.clock.advance(9_000);
    expect((await R.rabiesStatus(R.PET, '2030-02-01')).body.rules.version).toBe('2026.1');
    world.clock.advance(1_100);
    expect((await R.rabiesStatus(R.PET, '2030-02-01')).body.rules.version).toBe('2030.1');
  });
});

describe('[US-068] [FR-202] [SC-009-003] a published version is never changed, on any write path', () => {
  it('PUT, DELETE, run, publish and re-create on a published version are refused; the stored items do not move', async () => {
    await setup('2026-12-26', '2026-10-01');
    const draft = await openDraft();
    const inForce = await R.rules('GET', versionPath('2026.1'));
    expect(inForce.statusCode).toBe(200);
    expect(inForce.body).toMatchObject({ status: 'published', state: 'in_force' });
    const before = JSON.stringify(ver('2026.0001'));
    const frozen = R.snapshot(world);

    const put = await R.rules('PUT', draftPath('2026.1'), {
      body: { content: inForce.body.content },
      headers: R.ifMatch(5),
    });
    expect(put.statusCode).toBe(409);
    expect(reason(put)).toBe('version_published');
    const del = await R.rules('DELETE', draftPath('2026.1'), { headers: R.ifMatch(5) });
    expect(del.statusCode).toBe(409);
    expect(reason(del)).toBe('version_published');
    const run = await R.rules('POST', runsPath('2026.1'));
    expect(run.statusCode).toBe(409);
    expect(reason(run)).toBe('version_published');
    const pub = await R.rules('POST', publishPath('2026.1'), {
      body: { runId: '01MARS83M0TK8E1CGAGTFMBYCB' },
      headers: R.ifMatch(5),
    });
    expect(pub.statusCode).toBe(409);
    expect(reason(pub)).toBe('version_published');
    // A second draft while one is open is refused with the existing one (CL-17).
    const second = await R.rules('POST', DRAFTS, { body: {} });
    expect(second.statusCode).toBe(409);
    expect(JSON.stringify(second.body)).toContain(draft.id);

    expect(R.snapshot(world)).toBe(frozen);
    expect(JSON.stringify(ver('2026.0001'))).toBe(before);
    // The overview offers a new draft only through the create route; the open draft is the only mutable item.
    expect(catalog().draft.versionId).toBe(draft.id);
  });

  it('[FR-203] marking rules verified writes the catalogue overlay and history only: the stored version is byte-identical', async () => {
    await setup('2026-12-26', '2026-10-01');
    const before = JSON.stringify(ver('2026.0001'));
    const res = await R.rules('POST', verifyPath('2026.1'), {
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(ver('2026.0001'))).toBe(before);
    expect(catalog().published).toHaveLength(1);
  });
});

describe('[US-068] [FR-201] [SC-009-005] every publication gate refuses with nothing written', () => {
  it('first draft from the bundled content has no last-verified date: run_required, then not_verified per rule, then publishable', async () => {
    at('2026-12-26T09:00:00.000Z');
    const draft = await openDraft();
    expect(draft.id).toBe('2026.1');
    expect(catalog().published).toEqual([]);
    for (const rule of Object.values<any>(draft.content.rules))
      expect(rule.lastVerified).toBeUndefined();
    const sha = createHash('sha256').update(canonicalJson(draft.content)).digest('hex');
    expect(sha).toHaveLength(64);

    // Gate 1: no run at all.
    let frozen = R.snapshot(world);
    const noRun = await publish(draft.id, 1, '01MARS83M0TK8E1CGAGTFMBYCB');
    expect(noRun.statusCode).toBe(409);
    expect(reason(noRun)).toBe('run_required');
    expect(R.snapshot(world)).toBe(frozen);

    // Gate 3: a run exists but the rules carry no last-verified date: one issue per rule, in code order.
    const run = await runCases(draft.id);
    frozen = R.snapshot(world);
    const refused = await publish(draft.id, 1, run.runId);
    expect(refused.statusCode).toBe(400);
    const codes = Object.keys(draft.content.rules).sort();
    expect(issues(refused)).toEqual(
      codes.map((code) => ({
        path: ['content', 'rules', code, 'lastVerified'],
        code: 'not_verified',
      })),
    );
    expect(R.snapshot(world)).toBe(frozen);

    // The editor verifies every rule in the draft (date today, source): the saved content clears the run, a new run is needed.
    const saved = await saveDraft(draft.id, 1, draft.content, (c) => {
      for (const rule of Object.values<any>(c.rules))
        rule.lastVerified = { date: '2026-12-26', source: 'EUR-Lex 2026/133' };
    });
    expect(saved.statusCode).toBe(200);
    expect(ver('2026.0001')!.latestRun).toBeUndefined();
    const stale = await publish(draft.id, 2, run.runId);
    expect(stale.statusCode).toBe(409);
    expect(reason(stale)).toBe('run_required');
    const run2 = await runCases(draft.id);
    expect(run2.comparedWith).toBeNull();
    expect(run2.failed).toBe(0);
    const ok = await publish(draft.id, 2, run2.runId);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toMatchObject({
      version: '2026.1',
      basedOn: 'seed',
      state: 'in_force',
      withFailures: false,
    });
    expect(catalog().published.map((e: any) => e.versionId)).toEqual(['2026.1']);
    // The editor's name is recorded as the last-verified author, never exposed to a visitor.
    expect(JSON.stringify(ok.body.verification)).toContain(R.EDITOR_NAME);
    expect((await R.publicRules()).raw).not.toContain(R.EDITOR_NAME);
  });

  it('stale run (content edited after the run), wrong run id, stale If-Match and an engine major the deploy does not know', async () => {
    await setup('2026-12-26', '2026-10-01');
    const draft = await openDraft();
    const run = await runCases(draft.id);
    const edited = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.effectiveFrom = '2027-03-01';
    });
    expect(edited.statusCode).toBe(200);

    let frozen = R.snapshot(world);
    const old = await publish(draft.id, 2, run.runId);
    expect([old.statusCode, reason(old)]).toEqual([409, 'run_required']);
    const run2 = await runCases(draft.id);
    frozen = R.snapshot(world);
    const wrong = await publish(draft.id, 2, '01MARS83M0TK8E1CGAGTFMBYCC');
    expect([wrong.statusCode, reason(wrong)]).toEqual([409, 'run_required']);
    const conflict = await publish(draft.id, 1, run2.runId);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.code).toBe('VERSION_CONFLICT');
    expect(R.snapshot(world)).toBe(frozen);

    // Engine compatibility: a draft whose engine major is not the deployed one.
    const major = await saveDraft(draft.id, 2, edited.body.content, (c) => {
      c.engineMajor = 2;
    });
    expect(major.statusCode).toBe(200);
    frozen = R.snapshot(world);
    const refused = await R.rules('POST', runsPath(draft.id));
    expect([refused.statusCode, reason(refused)]).toEqual([409, 'engine_incompatible']);
    expect(R.snapshot(world)).toBe(frozen);
    // The saved content cleared the run, so the publication is refused at its first gate and nothing moves.
    const incompatible = await publish(draft.id, major.body.rowVersion, run2.runId);
    expect([incompatible.statusCode, reason(incompatible)]).toEqual([409, 'run_required']);
    expect(R.snapshot(world)).toBe(frozen);
  });

  it('[CL-18] out-of-bounds, unknown territory and a future last-verified date are refused with the field, nothing written', async () => {
    await setup('2026-12-26', '2026-10-01');
    const draft = await openDraft();
    const frozen = R.snapshot(world);
    const days = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.rules['RULE-RAB-3'].params.waitingDays = 400;
    });
    expect(days.statusCode).toBe(400);
    expect(JSON.stringify(issues(days))).toContain('waitingDays');
    const zone = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.coverage.destinations.push('ZZ');
    });
    expect(zone.statusCode).toBe(400);
    expect(JSON.stringify(issues(zone))).toContain('destinations');
    const future = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.rules['RULE-RAB-3'].lastVerified = { date: '2027-01-15', source: 'EUR-Lex 2026/133' };
    });
    expect(future.statusCode).toBe(400);
    const same = await saveDraft(draft.id, 1, draft.content, () => undefined);
    expect(same.statusCode).toBe(400);
    expect(issues(same)).toEqual([{ path: ['body'], code: 'no_changes' }]);
    expect(R.snapshot(world)).toBe(frozen);
  });

  it('[CL-17] [CL-18] one draft at a time, concurrent edits (the second save is refused with the current draft), discard, ids never reused', async () => {
    await setup('2026-12-26', '2026-10-01');
    const draft = await openDraft();
    const dup = await R.rules('POST', DRAFTS, { sub: R.EDITOR_2, body: {} });
    expect(dup.statusCode).toBe(409);
    expect(reason(dup)).toBe('draft_exists');
    // Two editors opened the draft at version 1: the first saves, the second is refused and nothing is overwritten.
    const first = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.rules['RULE-RAB-3'].params.waitingDays = 25;
    });
    expect(first.statusCode).toBe(200);
    const second = await saveDraft(
      draft.id,
      1,
      draft.content,
      (c) => {
        c.rules['RULE-RAB-3'].params.waitingDays = 28;
      },
      R.EDITOR_2,
    );
    expect(second.statusCode).toBe(409);
    expect(second.body.code).toBe('VERSION_CONFLICT');
    expect(JSON.stringify(second.body)).toContain('"waitingDays":25');
    // Discard (If-Match): the draft is gone, the id stays used, the next draft takes the next id.
    const discard = await R.rules('DELETE', draftPath(draft.id), { headers: R.ifMatch(2) });
    expect(discard.statusCode).toBe(204);
    expect(ver('2026.0002')).toBeUndefined();
    expect(catalog().draft ?? null).toBeNull();
    expect(catalog().usedVersions).toEqual(['2026.1', '2026.2']);
    const again = await openDraft();
    expect(again.id).toBe('2026.3');
    expect(catalog().usedVersions).toEqual(['2026.1', '2026.2', '2026.3']);
    const gone = await R.rules('PUT', draftPath('2026.2'), {
      body: { content: draft.content },
      headers: R.ifMatch(2),
    });
    expect(gone.statusCode).toBe(409);
    expect(reason(gone)).toBe('draft_not_found');
  });
});

describe('[US-069] [FR-203] [FR-170] verify -> the DISC-4 date and the stale flag move, no new version', () => {
  const stale = (): Record<string, string> => {
    const dates: Record<string, string> = {};
    for (const code of Object.keys(R.SEED.rules as object)) dates[code] = '2026-01-26';
    dates['RULE-RAB-3'] = '2025-11-26';
    return dates;
  };

  it('a rule verified 13 months ago warns, one verified 11 months ago does not; marking it moves the date and clears the warning', async () => {
    R.seedPublished(world, [
      R.makeVersion(
        '2026.1',
        '2026-04-22',
        R.verifiedContent('2026-01-26', { 'RULE-RAB-3': '2025-11-26' }),
      ),
    ]);
    await R.putChip(R.PET, '2026-01-10');
    await R.addRabies(R.PET, '2026-03-01', { validUntil: '2027-02-28' });
    expect(Object.keys(stale())).toContain('RULE-RAB-3');

    const warned = await R.rabiesStatus(R.PET, '2026-11-28');
    expect(warned.body.rules).toMatchObject({
      stale: true,
      staleRules: ['RULE-RAB-3'],
      lastVerifiedOn: '2025-11-26',
    });
    const pubBefore = PublicRulesSchema.parse((await R.publicRules()).body) as any;
    expect(pubBefore.current.rules.find((r: any) => r.ruleCode === 'RULE-RAB-3')).toMatchObject({
      lastVerifiedOn: '2025-11-26',
      stale: true,
    });

    const key = R.idem();
    const request = {
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133', note: 'Re-read the annex' },
      headers: key,
    };
    const marked = await R.rules('POST', verifyPath('2026.1'), request);
    expect(marked.statusCode).toBe(200);
    expect(RulesVersionViewSchema.parse(marked.body).verification['RULE-RAB-3']).toMatchObject({
      date: '2026-12-26',
      byName: R.EDITOR_NAME,
      source: 'EUR-Lex 2026/133',
      origin: 'reverification',
    });
    // No new version, no content change; one audit entry listing the rule; one history item.
    expect(catalog().published).toHaveLength(1);
    expect(catalog().draft ?? null).toBeNull();
    expect(R.audits(world, 'rules.verified')).toHaveLength(1);
    expect(JSON.stringify(R.audits(world, 'rules.verified')[0])).toContain('RULE-RAB-3');
    expect(rulesRows().filter((r) => String(r.SK).startsWith('VERIFY#'))).toHaveLength(1);

    // The next result: warning gone, the DISC-4 date is now the oldest of the others.
    world.clock.advance(11_000);
    const clean = await R.rabiesStatus(R.PET, '2026-11-28');
    expect(clean.body.rules).toMatchObject({ stale: false, lastVerifiedOn: '2026-01-26' });
    expect(clean.body.rules.staleRules ?? []).toEqual([]);
    const pubAfter = PublicRulesSchema.parse((await R.publicRules()).body) as any;
    expect(pubAfter.current.rules.find((r: any) => r.ruleCode === 'RULE-RAB-3')).toMatchObject({
      lastVerifiedOn: '2026-12-26',
    });
    for (const secret of [R.EDITOR_NAME, R.EDITOR, 'Re-read the annex']) {
      expect(clean.raw).not.toContain(secret);
      expect((await R.publicRules()).raw).not.toContain(secret);
    }

    // The same key again: the stored view, nothing more written.
    const frozen = R.snapshot(world);
    const replay = await R.rules('POST', verifyPath('2026.1'), request);
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(R.snapshot(world)).toBe(frozen);
    // Several rules at once: one audit entry listing them all.
    const many = await R.rules('POST', verifyPath('2026.1'), {
      body: { ruleCodes: ['RULE-RAB-1', 'RULE-RAB-2', 'RULE-ID-1'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect(many.statusCode).toBe(200);
    expect(R.audits(world, 'rules.verified')).toHaveLength(2);
  });

  it('only the version in force can be marked: a superseded version and a draft are refused', async () => {
    await setup('2027-06-25');
    const draft = await openDraft();
    const run = await runCases(draft.id);
    const saved = await saveDraft(draft.id, 1, draft.content, (c) => {
      c.effectiveFrom = '2027-06-01';
    });
    expect((await publish(draft.id, saved.body.rowVersion, run.runId)).statusCode).toBe(409);
    const run2 = await runCases(draft.id);
    expect((await publish(draft.id, saved.body.rowVersion, run2.runId)).statusCode).toBe(200);
    const frozen = R.snapshot(world);
    const old = await R.rules('POST', verifyPath('2026.1'), {
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect([old.statusCode, reason(old)]).toEqual([409, 'not_in_force']);
    const next = await openDraft();
    const onDraft = await R.rules('POST', verifyPath(next.id), {
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect(onDraft.statusCode).toBe(409);
    expect(R.snapshot(world)).not.toBe(frozen); // the draft creation itself
    expect(R.audits(world, 'rules.verified')).toHaveLength(0);
  });
});

describe('[US-069] [FR-205] the staleness job notifies the rules editors', () => {
  const seedVersion = (rab3: string, others: string): void => {
    const content = R.verifiedContent(others, { 'RULE-RAB-3': rab3 });
    R.seedPublished(world, [R.makeVersion('2026.1', '2026-01-01', content)]);
  };
  const inbox = async (sub: string): Promise<any[]> => {
    const res = await R.reminders('GET', '/v1/notifications', { sub });
    expect(res.statusCode).toBe(200);
    return res.body.items.filter((n: any) => n.type === 'rules_stale');
  };
  const job = () => runStalenessJob({}, { now: () => world.clock.now });

  it('a rule last verified 6 months ago: one notification per editor, a re-run writes nothing, a second rule falling due writes a new one', async () => {
    seedVersion('2026-06-26', '2026-10-01');
    R.setGroupMembers([R.EDITOR, R.EDITOR_2]);
    const first = await job();
    expect(first).toMatchObject({
      published: true,
      versionId: '2026.1',
      stale: 1,
      recipients: 2,
      written: 2,
    });
    for (const sub of [R.EDITOR, R.EDITOR_2]) {
      const items = await inbox(sub);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        titleKey: 'notifications.rulesStale.title',
        params: { count: 1, rules: 'RULE-RAB-3', version: '2026.1' },
        link: '/admin/rules',
      });
    }
    const counters = world.table.get(`USER#${R.EDITOR}`, 'COUNTERS');
    expect(counters?.unreadNotifications).toBe(1);

    // Dedupe: the same stale set is notified once, the counter is not touched again.
    const frozen = R.snapshot(world);
    const again = await job();
    expect(again).toMatchObject({ stale: 1, recipients: 2, written: 0 });
    expect(R.snapshot(world)).toBe(frozen);

    // A second rule falls due (the others were verified 2026-10-01: due 2027-04-01): a new notification listing both.
    at('2027-04-02T09:00:00.000Z');
    const second = await job();
    expect(second.stale).toBeGreaterThan(1);
    expect(second.written).toBe(2);
    const items = await inbox(R.EDITOR);
    expect(items).toHaveLength(2);
    expect(items.some((n: any) => String(n.params.rules).includes('RULE-RAB-3, '))).toBe(true);
    expect(world.table.get(`USER#${R.EDITOR}`, 'COUNTERS')?.unreadNotifications).toBe(2);
  });

  it('fresh dates write nothing; nothing published writes nothing; a missing date is due; no member is logged and writes nothing', async () => {
    seedVersion('2026-10-01', '2026-10-01');
    R.setGroupMembers([R.EDITOR]);
    let frozen = R.snapshot(world);
    expect(await job()).toEqual({
      published: true,
      versionId: '2026.1',
      stale: 0,
      recipients: 0,
      written: 0,
    });
    expect(R.snapshot(world)).toBe(frozen);

    world.table.rows.delete('RULES#eu-internal|CATALOG');
    resetRulesCaches();
    frozen = R.snapshot(world);
    expect(await job()).toEqual({ published: false, stale: 0, recipients: 0, written: 0 });
    expect(R.snapshot(world)).toBe(frozen);

    // A rule without any date is due from the publication day.
    const content = R.verifiedContent('2026-10-01') as any;
    delete content.rules['RULE-NB-1'].lastVerified;
    R.seedPublished(world, [R.makeVersion('2026.1', '2026-01-01', content)]);
    R.setGroupMembers([]);
    frozen = R.snapshot(world);
    expect(await job()).toMatchObject({ stale: 1, recipients: 0, written: 0 });
    expect(R.snapshot(world)).toBe(frozen);
    R.setGroupMembers([R.EDITOR]);
    expect(await job()).toMatchObject({ stale: 1, recipients: 1, written: 1 });
  });

  it('[FR-203] verifying the stale rule through the route stops the next run from notifying about it', async () => {
    seedVersion('2026-06-26', '2026-10-01');
    R.setGroupMembers([R.EDITOR]);
    expect((await job()).written).toBe(1);
    const marked = await R.rules('POST', verifyPath('2026.1'), {
      body: { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect(marked.statusCode).toBe(200);
    resetRulesCaches();
    expect(await job()).toMatchObject({ stale: 0, written: 0 });
  });

  it('[invariant 8, 9] the job writes nothing but notifications and counters of the editors: no RULES# item, no audit entry, no pet partition', async () => {
    seedVersion('2026-06-26', '2026-10-01');
    R.setGroupMembers([R.EDITOR]);
    const rulesBefore = JSON.stringify(rulesRows());
    const keysBefore = new Set(world.table.rows.keys());
    const from = world.log.length;
    await job();
    expect(JSON.stringify(rulesRows())).toBe(rulesBefore);
    const added = [...world.table.rows.keys()].filter((k) => !keysBefore.has(k));
    expect(added.map((k) => k.split('|')[1]?.split('#')[0]).sort()).toEqual(['COUNTERS', 'NOTIF']);
    for (const key of added) expect(key.startsWith(`USER#${R.EDITOR}|`)).toBe(true);
    for (const cmd of R.writesSince(world, from)) {
      const items: any[] = (cmd.input as any).TransactItems ?? [cmd.input];
      for (const it of items) {
        const part = it.Put ?? it.Update ?? it;
        const pk = String(part.Item?.PK ?? part.Key?.PK);
        expect(pk).toBe(`USER#${R.EDITOR}`);
      }
    }
    expect(R.audits(world)).toEqual([]);
  });
});

describe('[NFR-010] [NFR-013] [CL-25] staff access: 404 for everyone else, on the 8 admin routes', () => {
  type Call = [string, string, unknown?, Record<string, string>?];
  const routes = (): Record<string, Call> => ({
    overview: ['GET', '/v1/admin/rules'],
    version: ['GET', versionPath('2026.1')],
    create: ['POST', DRAFTS, {}],
    update: ['PUT', draftPath('2026.2'), { content: R.SEED }, R.ifMatch(1)],
    discard: ['DELETE', draftPath('2026.2'), undefined, R.ifMatch(1)],
    run: ['POST', runsPath('2026.2')],
    publish: ['POST', publishPath('2026.2'), { runId: '01MARS83M0TK8E1CGAGTFMBYCB' }, R.ifMatch(1)],
    verify: [
      'POST',
      verifyPath('2026.1'),
      { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' },
      R.idem(),
    ],
  });
  const send = (call: Call, opts: R.CallOptions): Promise<R.Reply> =>
    R.rules(call[0], call[1], {
      ...opts,
      ...(call[2] !== undefined && { body: call[2] }),
      ...(call[3] !== undefined && { headers: call[3] }),
    });

  it.each([
    ['support only', R.SUPPORT],
    ['a plain owner (no staff group)', R.OWNER],
    ['another owner', R.INTRUDER],
  ])('%s gets 404 on every admin route and nothing is written', async (_name, sub) => {
    await setup('2026-12-26', '2026-10-01');
    await openDraft();
    const frozen = R.snapshot(world);
    for (const [name, call] of Object.entries(routes())) {
      const res = await send(call, { sub });
      expect([name, res.statusCode]).toEqual([name, 404]);
      expect(res.raw).not.toContain('RULE-RAB');
    }
    expect(R.snapshot(world)).toBe(frozen);
  });

  it('a token that still says rules-editor after the group was removed (live check), and an editor without MFA, get 404', async () => {
    await setup('2026-12-26', '2026-10-01');
    D.groupsOf[R.EDITOR_2] = [];
    clearStaffCache();
    const revoked = await R.rules('GET', '/v1/admin/rules', {
      sub: R.EDITOR_2,
      claimGroups: ['rules-editor'],
    });
    expect(revoked.statusCode).toBe(404);
    D.cognito.on(AdminGetUserCommand, { Username: R.EDITOR }).resolves({
      Username: R.EDITOR,
      Enabled: true,
      UserMFASettingList: [],
    });
    clearStaffCache();
    const noMfa = await R.rules('GET', '/v1/admin/rules', { sub: R.EDITOR });
    expect(noMfa.statusCode).toBe(404);
  });

  it('[CL-25] an admin without any other group opens, drafts, runs and publishes; the owner and the visitor read no admin data', async () => {
    await setup('2026-12-26', '2026-10-01');
    const overview = await R.rules('GET', '/v1/admin/rules', { sub: R.ADMIN });
    expect(overview.statusCode).toBe(200);
    const draft = await openDraft({}, R.ADMIN);
    const saved = await saveDraft(
      draft.id,
      1,
      draft.content,
      (c) => {
        c.effectiveFrom = '2028-01-01';
      },
      R.ADMIN,
    );
    expect(saved.statusCode).toBe(200);
    const run = await runCases(draft.id, R.ADMIN);
    expect((await publish(draft.id, 2, run.runId, undefined, R.ADMIN)).statusCode).toBe(200);
    expect(R.audits(world, 'rules.version_published')[0]).toMatchObject({ actorId: R.ADMIN });
    // The public route answers a visitor; it carries no admin or editor data.
    const page = await R.publicRules();
    expect(page.statusCode).toBe(200);
    for (const secret of [
      'Admin Person',
      R.EDITOR_NAME,
      R.ADMIN,
      'contentSha256',
      'justification',
    ]) {
      expect(page.raw).not.toContain(secret);
    }
  });
});

describe('data-model 009 invariants after a whole lifecycle', () => {
  it('invariants 1 to 11 hold; every RULES# write has exactly one audit entry; catalogVersion grows by 1 per catalogue write', async () => {
    await setup('2027-06-25', '2026-12-01');
    const versions: number[] = [catalog().catalogVersion];
    const snapshotCv = (): void => void versions.push(catalog().catalogVersion);
    const published2026 = JSON.stringify(ver('2026.0001'));

    // Cycle 1: a failing publication with a justification.
    const d1 = await openDraft();
    snapshotCv();
    const s1 = await saveDraft(d1.id, 1, d1.content, (c) => {
      c.effectiveFrom = '2027-06-01';
      c.rules['RULE-RAB-3'].params.waitingDays = 30;
    });
    snapshotCv();
    const r1 = await runCases(d1.id);
    snapshotCv();
    expect((await publish(d1.id, s1.body.rowVersion, r1.runId, JUSTIFICATION)).statusCode).toBe(
      200,
    );
    snapshotCv();
    // Cycle 2: a draft discarded.
    const d2 = await openDraft();
    snapshotCv();
    expect((await R.rules('DELETE', draftPath(d2.id), { headers: R.ifMatch(1) })).statusCode).toBe(
      204,
    );
    snapshotCv();
    // Cycle 3: a verification of the version in force.
    const marked = await R.rules('POST', verifyPath('2027.1'), {
      body: { ruleCodes: ['RULE-RAB-3', 'RULE-RAB-4'], source: 'EUR-Lex 2026/133' },
      headers: R.idem(),
    });
    expect(marked.statusCode).toBe(200);
    snapshotCv();
    // An open draft at the end (invariant 3 with a draft present).
    const d3 = await openDraft();
    snapshotCv();

    // 10: catalogVersion +1 per catalogue write (create, run: 0, edit: 0, publish, create, discard, verify, create).
    expect(versions.slice(1).map((v, i) => v - versions[i]!)).toEqual([1, 0, 0, 1, 1, 1, 1, 1]);

    const cat = catalog();
    const items = rulesRows().filter((r) => String(r.SK).startsWith('VER#'));
    // 1: a published item is never changed (the 2026.1 bytes are as seeded; 2027.1 stays published with its content).
    expect(JSON.stringify(ver('2026.0001'))).toBe(published2026);
    // 2: every catalogue entry matches a published VER item with the same checksum.
    for (const entry of cat.published) {
      const item = ver(entry.sortKey)!;
      expect(item.status).toBe('published');
      expect(item.contentSha256).toBe(entry.contentSha256);
      const stored = JSON.parse(gunzipSync(item.contentGz as Buffer).toString());
      expect(createHash('sha256').update(canonicalJson(stored)).digest('hex')).toBe(
        entry.contentSha256,
      );
    }
    expect(cat.published.map((e: any) => e.versionId)).toEqual(['2026.1', '2027.1']);
    // 3: at most one draft, named by the catalogue; every draft item is that one.
    const drafts = items.filter((i) => i.status === 'draft');
    expect(drafts.map((i) => i.versionId)).toEqual([d3.id]);
    expect(cat.draft.versionId).toBe(d3.id);
    // 4: usedVersions has no duplicate and never reassigns a discarded id.
    expect(new Set(cat.usedVersions).size).toBe(cat.usedVersions.length);
    expect(cat.usedVersions).toEqual(['2026.1', '2027.1', '2027.2', '2027.3']);
    expect(d3.id).toBe('2027.3');
    // 5: withFailures = run.failed > 0; the justification exists iff withFailures; the run is by the deployed engine.
    const v2027 = ver('2027.0001')!;
    const entry = cat.published.find((e: any) => e.versionId === '2027.1');
    expect(entry.withFailures).toBe(true);
    expect(v2027.justification).toBe(JUSTIFICATION);
    expect(v2027.latestRun.engineVersion).toBe(r1.engineVersion);
    expect(v2027.latestRun.contentSha256).toBe(v2027.contentSha256);
    expect(ver('2026.0001')!.justification).toBeUndefined();
    // 6: every published version has lastVerified on every rule.
    for (const e of cat.published) {
      const content = JSON.parse(gunzipSync(ver(e.sortKey)!.contentGz as Buffer).toString());
      for (const rule of Object.values<any>(content.rules)) {
        expect(rule.lastVerified?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(rule.lastVerified?.source).not.toBe('');
      }
    }
    // 7: every transaction that writes a RULES# item carries exactly one audit entry.
    const rulesTx = world.log.filter(
      (c) =>
        c.kind === 'Transact' &&
        ((c.input as any).TransactItems as any[]).some((t) =>
          String(
            (t.Put ?? t.Update ?? t.Delete).Item?.PK ?? (t.Put ?? t.Update ?? t.Delete).Key?.PK,
          ).startsWith('RULES#'),
        ),
    );
    expect(rulesTx.length).toBeGreaterThanOrEqual(8);
    for (const tx of rulesTx) {
      const auditPuts = ((tx.input as any).TransactItems as any[]).filter(
        (t) => t.Put?.TableName === 'audit',
      );
      expect(auditPuts).toHaveLength(1);
    }
    expect(
      R.audits(world)
        .map((a) => a.action)
        .sort(),
    ).toEqual(
      [
        'rules.cases_run',
        'rules.draft_created',
        'rules.draft_created',
        'rules.draft_created',
        'rules.draft_discarded',
        'rules.draft_updated',
        'rules.verified',
        'rules.version_published',
      ].sort(),
    );
    // 8: reading statuses and the dashboard writes nothing at all.
    await R.addRabies(R.PET, '2027-06-20', { validUntil: '2028-06-19' });
    const from = world.log.length;
    for (const date of ['2027-07-01', '2027-07-12', '2027-01-10'])
      await R.rabiesStatus(R.PET, date);
    expect((await R.reminders('GET', '/v1/dashboard')).statusCode).toBe(200);
    expect((await R.records('GET', `/v1/pets/${R.PET}/health-status`)).statusCode).toBe(200);
    expect(R.writesSince(world, from)).toEqual([]);
    expect(
      JSON.stringify([...world.table.rows.values()].filter((r) => String(r.PK).startsWith('PET#'))),
    ).not.toMatch(/rabiesSnapshot|rabiesStatus/);
    // 11: no RULES# item carries an index key.
    for (const row of rulesRows()) {
      expect(Object.keys(row).filter((k) => /^(LSI|GSI)/.test(k))).toEqual([]);
    }
    RulesOverviewSchema.parse((await R.rules('GET', '/v1/admin/rules')).body);
  });
});
