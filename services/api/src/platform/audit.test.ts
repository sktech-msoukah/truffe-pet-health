import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_WRITE_FAILED_METRIC,
  AuditWriteError,
  writeAudit,
  type AuditInput,
} from './audit.js';

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));
const ddb = mockClient(docClient);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const HMAC = '9b1d0c5a7e3f4a2b8c6d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b';
const NOW = new Date('2026-11-28T08:10:00.123Z');

const deps = (extra = {}) => ({
  client: docClient,
  tableName: 'audit-table',
  now: () => NOW,
  newId: () => '01JE0F8Q2N3V4W5X6Y7Z8A9BCD',
  ...extra,
});
const input = (extra: Partial<AuditInput> = {}): AuditInput => ({
  action: AuditAction.SIGNIN_SUCCESS,
  actorId: SUB,
  targetType: 'user',
  targetId: SUB,
  correlationId: 'c-91f2',
  ...extra,
});
const sentItem = (): Record<string, unknown> =>
  ddb.commandCalls(PutCommand)[0]!.args[0].input.Item as Record<string, unknown>;

beforeEach(() => {
  ddb.reset();
  ddb.on(PutCommand).resolves({});
});

describe('writeAudit', () => {
  it('[NFR-014] writes an entry with keys, indexes, ULID and condition', async () => {
    await writeAudit(input(), {}, deps());
    const call = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(call.TableName).toBe('audit-table');
    expect(call.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(sentItem()).toMatchObject({
      PK: 'AUDIT#2026-11-28#0',
      SK: '2026-11-28T08:10:00.123Z#01JE0F8Q2N3V4W5X6Y7Z8A9BCD',
      GSI1PK: `ACTOR#${SUB}`,
      GSI2PK: `TARGET#user#${SUB}`,
      entityType: 'AuditEntry',
      action: 'auth.signin.success',
      correlationId: 'c-91f2',
    });
  });

  it('[NFR-014] generates a 26-character ULID by default', async () => {
    await writeAudit(input(), {}, { ...deps(), newId: undefined as never });
    expect(sentItem().auditId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('[NFR-014] sets the TTL to 1 year after the entry', async () => {
    await writeAudit(input(), {}, deps());
    expect(sentItem().expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 365 * 86_400);
  });

  it('[NFR-014] accepts the actor forms anon, sub and unknown:<hmac>', async () => {
    await writeAudit(
      input({
        actorId: 'anon',
        action: AuditAction.SIGNUP_REQUESTED,
        targetType: 'email',
        targetId: HMAC,
        sourceIpHash: HMAC,
      }),
      {},
      deps(),
    );
    await writeAudit(
      input({ actorId: `unknown:${HMAC}`, targetType: 'email', targetId: HMAC }),
      {},
      deps(),
    );
    await writeAudit(input(), {}, deps());
    const actors = ddb
      .commandCalls(PutCommand)
      .map((c) => (c.args[0].input.Item as Record<string, string>).GSI1PK);
    expect(actors).toEqual(['ACTOR#anon', `ACTOR#unknown:${HMAC}`, `ACTOR#${SUB}`]);
  });

  it('[NFR-014] rejects an actor that looks like an email or an IP address', async () => {
    for (const actorId of ['claire@example.com', '203.0.113.7', 'unknown:claire@example.com']) {
      await expect(writeAudit(input({ actorId }), {}, deps())).rejects.toBeInstanceOf(
        AuditWriteError,
      );
    }
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-014] rejects an unknown action', async () => {
    await expect(
      writeAudit(input({ action: 'auth.made.up' as never }), {}, deps()),
    ).rejects.toThrow('unknown audit action');
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-014] rejects a non-hashed email target and a non-hashed IP', async () => {
    await expect(
      writeAudit(input({ targetType: 'email', targetId: 'claire@example.com' }), {}, deps()),
    ).rejects.toBeInstanceOf(AuditWriteError);
    await expect(
      writeAudit(input({ sourceIpHash: '203.0.113.7' }), {}, deps()),
    ).rejects.toBeInstanceOf(AuditWriteError);
  });

  it('[NFR-014] stores no email, IP address or token in the item', async () => {
    await writeAudit(
      input({
        actorId: 'anon',
        action: AuditAction.SIGNUP_REQUESTED,
        targetType: 'email',
        targetId: HMAC,
        sourceIpHash: HMAC,
        reason: 'sign-up',
      }),
      {},
      deps(),
    );
    const json = JSON.stringify(sentItem());
    expect(json).not.toMatch(/@/);
    expect(json).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(json.toLowerCase()).not.toMatch(/token|password|email":/);
    expect(sentItem().sourceIpHash).toBe(HMAC);
  });

  it('[NFR-014] throws on a DynamoDB failure by default', async () => {
    ddb.on(PutCommand).rejects(new Error('boom'));
    await expect(writeAudit(input(), {}, deps())).rejects.toBeInstanceOf(AuditWriteError);
  });

  it('[NFR-014] bestEffort logs and counts a failure without throwing or leaking PII', async () => {
    ddb.on(PutCommand).rejects(new Error('boom'));
    const log = { error: vi.fn() };
    const metrics = { addMetric: vi.fn() };
    await expect(
      writeAudit(input(), { bestEffort: true }, deps({ logger: log, metrics })),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(SUB);
    expect(metrics.addMetric).toHaveBeenCalledWith(AUDIT_WRITE_FAILED_METRIC, 'Count', 1);
  });

  it('[NFR-014] bestEffort also swallows validation failures', async () => {
    const log = { error: vi.fn() };
    const metrics = { addMetric: vi.fn() };
    await writeAudit(
      input({ action: 'nope' as never }),
      { bestEffort: true },
      deps({ logger: log, metrics }),
    );
    expect(log.error).toHaveBeenCalledOnce();
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-014] fails clearly when the table name is not configured', async () => {
    const saved = process.env.AUDIT_TABLE_NAME;
    delete process.env.AUDIT_TABLE_NAME;
    try {
      await expect(
        writeAudit(input(), {}, { ...deps(), tableName: undefined as never }),
      ).rejects.toThrow('AUDIT_TABLE_NAME');
    } finally {
      if (saved !== undefined) process.env.AUDIT_TABLE_NAME = saved;
    }
  });
});

describe('buildAuditItem', () => {
  it('[NFR-014] is pure and identical for identical inputs', async () => {
    const { buildAuditItem } = await import('./audit.js');
    const o = { now: NOW, newId: () => '01JE0F8Q2N3V4W5X6Y7Z8A9BCD' };
    const a = buildAuditItem(input({ details: { changed: 'a,b' } }), o);
    expect(a).toEqual(buildAuditItem(input({ details: { changed: 'a,b' } }), o));
    expect(a).toMatchObject({
      PK: 'AUDIT#2026-11-28#0',
      auditId: '01JE0F8Q2N3V4W5X6Y7Z8A9BCD',
      createdAt: '2026-11-28T08:10:00.123Z',
      details: { changed: 'a,b' },
    });
  });
  it('[NFR-014] validates like writeAudit', async () => {
    const { buildAuditItem } = await import('./audit.js');
    expect(() => buildAuditItem(input({ actorId: 'bad' }), { now: NOW })).toThrow(AuditWriteError);
  });
});
