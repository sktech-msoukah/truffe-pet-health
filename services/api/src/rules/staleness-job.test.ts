// Tests of `rules-staleness-job` (009 CL-23, D13, AP-72) [FR-205] [US-069] [NFR-028].
import {
  CognitoIdentityProviderClient,
  ListUsersInGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface WriteCall {
  sub: string;
  at: string;
  dedupeKey: string;
  params: { count: number; rules: string; version: string };
  [k: string]: unknown;
}
const h = vi.hoisted(() => ({
  write: vi.fn(),
  log: [] as { level: string; msg: string; ctx: unknown }[],
}));
vi.mock('../notifications/write.ts', () => ({ writeNotification: h.write }));
vi.mock('../platform/logger.ts', () => {
  const rec = (level: string) => (msg: string, ctx?: unknown) => h.log.push({ level, msg, ctx });
  return { logger: { info: rec('info'), warn: rec('warn'), error: rec('error') } };
});

import { resetRulesCaches } from './catalog.ts';
import { handler, registerStalenessJob, runStalenessJob } from './staleness-job.ts';
import { SEED, addVersions, installDb, makeVersion, newDb, type FakeDb } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cog = mockClient(CognitoIdentityProviderClient);
let db: FakeDb;
let written: Map<string, unknown>;

const rulesWith = (dates: Record<string, string | undefined>) => {
  const rules = structuredClone(SEED.rules) as Record<string, Record<string, unknown>>;
  for (const [code, rule] of Object.entries(rules)) {
    const date = code in dates ? dates[code] : dates['*'];
    if (date !== undefined) rule.lastVerified = { date, source: 'Regulation check' };
    else delete rule.lastVerified;
  }
  return { ...SEED, rules };
};

const seed = (dates: Record<string, string | undefined>, extra = {}, publishedAt?: string) => {
  const v = makeVersion(
    '2026.1',
    '2026-01-01',
    rulesWith(dates),
    publishedAt ? { publishedAt } : {},
  );
  addVersions(db, [v], extra);
};

const member = (sub: string) => ({
  Username: `user-${sub}`,
  Attributes: [
    { Name: 'sub', Value: sub },
    { Name: 'email', Value: `${sub}@example.test` },
  ],
});
const wcall = (i: number): WriteCall => (h.write.mock.calls.at(i) as [WriteCall])[0];
const at = (iso: string) => ({ now: () => new Date(iso) });

beforeEach(() => {
  ddb.reset();
  cog.reset();
  h.write.mockReset();
  h.log.length = 0;
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.USER_POOL_ID = 'pool-1';
  process.env.RULES_EDITOR_GROUP = 'rules-editor';
  delete process.env.RULES_PACK_ID;
  resetRulesCaches();
  db = newDb();
  installDb(ddb, db);
  written = new Map();
  // Same (sub, at, dedupeKey) is the same notification, as in the real writer.
  h.write.mockImplementation((i: { sub: string; at: string; dedupeKey: string }) => {
    const k = `${i.sub}|${i.at}|${i.dedupeKey}`;
    const created = !written.has(k);
    written.set(k, i);
    return Promise.resolve({ notificationId: k, created });
  });
  cog.on(ListUsersInGroupCommand).resolves({ Users: [member('sub-a'), member('sub-b')] });
});
afterEach(() => resetRulesCaches());

describe('registration', () => {
  it('[FR-205] exposes the marker', () => {
    expect(registerStalenessJob()).toBe('rules.staleness-registered');
  });
});

describe('rules-staleness-job', () => {
  it('[FR-205] 6 months minus 1 day: nothing is written', async () => {
    seed({ '*': '2026-07-01' });
    const out = await runStalenessJob({}, at('2026-12-30T10:00:00Z'));
    expect(out.stale).toBe(0);
    expect(h.write).not.toHaveBeenCalled();
    expect(cog.commandCalls(ListUsersInGroupCommand)).toHaveLength(0);
  });

  it('[US-069] exactly 6 months: one notification per member, deterministic at and key', async () => {
    seed({ '*': '2026-07-01' });
    const out = await runStalenessJob({}, at('2026-12-31T23:30:00Z')); // 2027-01-01 00:30 Paris
    expect(out).toMatchObject({ stale: 12, recipients: 2, written: 2 });
    expect(h.write).toHaveBeenCalledTimes(2);
    const call = wcall(0);
    expect(call).toMatchObject({
      sub: 'sub-a',
      type: 'rules_stale',
      at: '2026-12-31T23:00:00.000Z',
      titleKey: 'notifications.rulesStale.title',
      link: '/admin/rules',
    });
    expect(call.dedupeKey.startsWith('rules-stale#eu-internal#2026.1#RULE-ECH-1@2026-07-01|')).toBe(
      true,
    );
    expect(call.dedupeKey.split('#')[3]!.split('|')).toHaveLength(12);
    expect(call.params).toMatchObject({ count: 12, version: '2026.1' });
    expect(call.params.rules.split(', ')).toHaveLength(12);
    expect(wcall(1).sub).toBe('sub-b');
  });

  it('[FR-205] 3 consecutive runs (clock moving forward) still leave one notification per member', async () => {
    seed({ '*': '2026-07-01' });
    for (const iso of ['2027-01-01T09:00:00Z', '2027-01-02T09:00:00Z', '2027-01-03T09:00:00Z']) {
      await runStalenessJob({}, at(iso));
    }
    expect(written.size).toBe(2);
  });

  it('[FR-205] a second rule falling due creates one new notification listing both', async () => {
    seed({ '*': '2026-12-01', 'RULE-RAB-1': '2026-06-01', 'RULE-RAB-2': '2026-06-10' });
    await runStalenessJob({}, at('2026-12-05T09:00:00Z'));
    expect(written.size).toBe(2);
    const first = wcall(0);
    expect(first.params).toMatchObject({ count: 1, rules: 'RULE-RAB-1' });
    await runStalenessJob({}, at('2026-12-10T09:00:00Z'));
    expect(written.size).toBe(4);
    const last = wcall(-1);
    expect(last.params).toMatchObject({ count: 2, rules: 'RULE-RAB-1, RULE-RAB-2' });
    expect(last.dedupeKey).toBe(
      'rules-stale#eu-internal#2026.1#RULE-RAB-1@2026-06-01|RULE-RAB-2@2026-06-10',
    );
    // `at` = latest due day (2026-12-10) at 00:00 Paris, whatever the run time.
    expect(last.at).toBe('2026-12-09T23:00:00.000Z');
    await runStalenessJob({}, at('2026-12-20T09:00:00Z'));
    expect(written.size).toBe(4);
  });

  it('[CL-23] a missing date is due from publication and is keyed `missing`', async () => {
    seed({ '*': '2026-12-01', 'RULE-NB-1': undefined }, {}, '2026-06-15T08:00:00.000Z');
    const out = await runStalenessJob({}, at('2026-12-15T09:00:00Z'));
    expect(out.stale).toBe(1);
    expect(wcall(0).dedupeKey).toBe('rules-stale#eu-internal#2026.1#RULE-NB-1@missing');
    expect(wcall(0).at).toBe('2026-06-14T22:00:00.000Z');
  });

  it('[FR-203] a verification overlay moves the due date', async () => {
    seed(
      { '*': '2026-01-01' },
      { verification: { '2026.1': { 'RULE-RAB-1': { date: '2026-12-01' } } } },
    );
    const out = await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    expect(out.stale).toBe(11);
    expect(wcall(0).params.rules).not.toContain('RULE-RAB-1');
  });

  it('[FR-205] no member: nothing written, RulesStaleNoRecipient logged', async () => {
    seed({ '*': '2026-01-01' });
    cog.on(ListUsersInGroupCommand).resolves({ Users: [] });
    const out = await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    expect(out).toMatchObject({ recipients: 0, written: 0 });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.log.some((l) => l.msg === 'RulesStaleNoRecipient')).toBe(true);
  });

  it('[FR-205] nothing published: no-op', async () => {
    const out = await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    expect(out).toEqual({ published: false, stale: 0, recipients: 0, written: 0 });
    expect(cog.commandCalls(ListUsersInGroupCommand)).toHaveLength(0);
  });

  it('[FR-205] pages through ListUsersInGroup and keeps only sub', async () => {
    seed({ '*': '2026-01-01' });
    cog
      .on(ListUsersInGroupCommand)
      .resolvesOnce({ Users: [member('sub-a')], NextToken: 'next' })
      .resolvesOnce({ Users: [member('sub-b'), member('sub-a')] });
    const out = await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    const calls = cog.commandCalls(ListUsersInGroupCommand);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.args[0].input).toMatchObject({
      UserPoolId: 'pool-1',
      GroupName: 'rules-editor',
    });
    expect(calls[1]!.args[0].input.NextToken).toBe('next');
    expect(out.recipients).toBe(2);
    expect(JSON.stringify(h.write.mock.calls)).not.toContain('example.test');
    expect(JSON.stringify(h.log)).not.toContain('example.test');
  });

  it('[CR-11] the editors group is looked up by name when RULES_EDITOR_GROUP is unset', async () => {
    delete process.env.RULES_EDITOR_GROUP;
    seed({ '*': '2026-01-01' });
    await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    expect(cog.commandCalls(ListUsersInGroupCommand)[0]!.args[0].input.GroupName).toBe(
      'rules-editor',
    );
  });

  it('[CL-23] [CR-11] RulesStalenessChecked is logged once, after the notifications, with written and failed', async () => {
    seed({ '*': '2026-01-01' });
    const order: string[] = [];
    h.write.mockImplementation(() => {
      order.push('write');
      return Promise.resolve({ notificationId: 'n', created: true });
    });
    await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    const checked = h.log.filter((l) => l.msg === 'RulesStalenessChecked');
    expect(checked).toHaveLength(1);
    expect(checked[0]!.ctx).toMatchObject({
      versionId: '2026.1',
      stale: 12,
      recipients: 2,
      written: 2,
      failed: 0,
    });
    expect(order).toEqual(['write', 'write']);
    expect(h.log.map((l) => l.msg).indexOf('RulesStalenessChecked')).toBe(h.log.length - 1);
  });

  it('[CL-23] RulesStalenessChecked also reports written 0 without a recipient', async () => {
    seed({ '*': '2026-01-01' });
    cog.on(ListUsersInGroupCommand).resolves({ Users: [] });
    await runStalenessJob({}, at('2026-12-29T09:00:00Z'));
    const checked = h.log.find((l) => l.msg === 'RulesStalenessChecked');
    expect(checked?.ctx).toMatchObject({ recipients: 0, written: 0 });
  });

  it('[FR-205] a failed write is retried by failing the run after the other members are served', async () => {
    seed({ '*': '2026-01-01' });
    h.write.mockRejectedValueOnce(new Error('ddb down'));
    await expect(runStalenessJob({}, at('2026-12-29T09:00:00Z'))).rejects.toThrow(/not written/);
    expect(h.write).toHaveBeenCalledTimes(2);
  });

  it('[FR-205] the clock override works only when allowed; the handler uses the real clock otherwise', async () => {
    seed({ '*': '2026-07-01' });
    // Pin the real clock before the verification ages out, so the check does not depend on today.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-01T10:00:00Z') });
    let ignored;
    try {
      ignored = await handler({ asOf: '2027-01-02T10:00:00Z' });
    } finally {
      vi.useRealTimers();
    }
    expect(ignored.stale).toBe(0);
    process.env.ALLOW_CLOCK_OVERRIDE = 'true';
    try {
      const out = await handler({ asOf: '2027-01-02T10:00:00Z' });
      expect(out.stale).toBe(12);
    } finally {
      delete process.env.ALLOW_CLOCK_OVERRIDE;
    }
  });
});
