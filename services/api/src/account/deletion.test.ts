import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getDocClient } from '../platform/ddb.ts';
import { NotFoundError } from '../platform/errors.ts';

const h = vi.hoisted(() => ({
  signOut: vi.fn(),
  audit: vi.fn(),
  invalidate: vi.fn(),
  cancelNotifications: vi.fn(),
}));
vi.mock('../identity/cognito.ts', () => ({ adminUserGlobalSignOut: h.signOut }));
vi.mock('../platform/audit.ts', () => ({ writeAudit: h.audit }));
vi.mock('../platform/middleware/session-guard.ts', () => ({ invalidateSession: h.invalidate }));
vi.mock('../platform/secrets.ts', () => ({
  deletionEvidenceHmac: () => Promise.resolve('a'.repeat(64)),
}));
vi.mock('./registry.ts', () => ({ cancelUserNotifications: h.cancelNotifications }));

import { startAccountDeletion } from './deletion.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const HMAC = 'a'.repeat(64);
const ddb = mockClient(getDocClient());
afterEach(() => expectAllCommandsSafe(ddb));

const mailer = { send: vi.fn() };
const startPurge = vi.fn();
const base = { actorId: SUB, email: 'claire@example.com', lang: 'en' as const };
const deps = () => ({
  now: () => NOW,
  newId: () => '01JFA2B3C4D5E6F7G8H9J0K1L2',
  startPurge,
  mailer,
});

const items = () => ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;

const canceled = (codes: string[], profileItem?: Record<string, unknown>) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code, i) => ({
      Code,
      ...(i === 0 && profileItem ? { Item: profileItem as never } : {}),
    })),
  });

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  process.env.USER_POOL_ID = 'eu-west-1_TEST';
  ddb.reset();
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(UpdateCommand).resolves({});
  Object.values(h).forEach((m) => m.mockReset());
  mailer.send.mockReset().mockResolvedValue('sent');
  startPurge.mockReset().mockResolvedValue(undefined);
  h.signOut.mockResolvedValue(undefined);
  h.audit.mockResolvedValue(undefined);
  h.cancelNotifications.mockResolvedValue(0);
});

describe('startAccountDeletion', () => {
  it('[FR-024] one transaction: PROFILE to deleting without GSI2, ACTIVITY, evidence put', async () => {
    const result = await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(result).toEqual({
      started: true,
      deletionId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      requestedAt: '2026-12-22T10:00:00.000Z',
    });
    const [profile, activity, evidence] = items();
    expect(profile!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'PROFILE' },
      ConditionExpression: 'attribute_exists(PK) AND #status <> :deleting',
      ExpressionAttributeValues: { ':deleting': 'deleting', ':now': '2026-12-22T10:00:00.000Z' },
    });
    expect(profile!.Update!.UpdateExpression).toContain('REMOVE #g1, #g2');
    expect(profile!.Update!.UpdateExpression).toContain('tokensValidAfter = :now');
    expect(activity!.Update!.Key).toEqual({ PK: `USER#${SUB}`, SK: 'ACTIVITY' });
    expect(evidence!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        PK: `DELETION#${HMAC}`,
        SK: 'EVIDENCE',
        trigger: 'user',
        pendingSub: SUB,
        GSI2PK: 'PURGEPENDING',
        deletionId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      },
    });
  });

  it('[FR-024] [FR-195] an account without ACTIVITY is deleted: no existence condition, entityType if_not_exists (F-06)', async () => {
    for (const trigger of ['user', 'support'] as const) {
      ddb.reset();
      ddb.on(TransactWriteCommand).resolves({});
      ddb.on(QueryCommand).resolves({ Items: [] });
      const r = await startAccountDeletion(SUB, { ...base, trigger }, deps());
      expect(r.started).toBe(true);
      const activity = items()[1]!.Update!;
      expect(activity.ConditionExpression).toBeUndefined();
      expect(activity.UpdateExpression).toBe('SET #et = if_not_exists(#et, :t) REMOVE #g1, #g2');
      expect(activity.ExpressionAttributeValues).toEqual({ ':t': 'UserActivity' });
    }
  });

  it('[FR-215] trigger inactivity guards ACTIVITY.GSI2PK with the PURGEDUE key', async () => {
    await startAccountDeletion(
      SUB,
      { ...base, trigger: 'inactivity', actorId: 'anon', purgeDueKey: 'PURGEDUE#2026-12-22' },
      deps(),
    );
    const activity = items()[1]!.Update!;
    expect(activity.ConditionExpression).toBe('#g1 = :purgeDueKey');
    expect(activity.ExpressionAttributeValues).toMatchObject({
      ':purgeDueKey': 'PURGEDUE#2026-12-22',
    });
  });

  it('[FR-215] inactivity with a moved GSI2PK (user signed in) is cancelled and nothing else is written', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled(['None', 'ConditionalCheckFailed', 'None']));
    const r = await startAccountDeletion(
      SUB,
      { ...base, trigger: 'inactivity', actorId: 'anon', purgeDueKey: 'PURGEDUE#2026-12-22' },
      deps(),
    );
    expect(r).toEqual({ started: false, reason: 'inactivity_cancelled' });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(h.signOut).not.toHaveBeenCalled();
    expect(startPurge).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('[FR-215] inactivity without purgeDueKey is a programming error', async () => {
    await expect(
      startAccountDeletion(SUB, { ...base, trigger: 'inactivity', actorId: 'anon' }, deps()),
    ).rejects.toThrow('purgeDueKey');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-024] an account already deleting is reported, nothing else is started', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled(['ConditionalCheckFailed', 'None', 'None'], { status: { S: 'deleting' } }));
    const r = await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(r).toEqual({ started: false, reason: 'already_deleting' });
    expect(startPurge).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('[FR-024] an unknown account is not found', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled(['ConditionalCheckFailed', 'None', 'None']));
    await expect(
      startAccountDeletion(SUB, { ...base, trigger: 'support' }, deps()),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-024] other transaction errors propagate', async () => {
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    await expect(startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps())).rejects.toThrow(
      'boom',
    );
  });

  it('[FR-021] pending exports become cancelled with a status condition; a finished one is skipped', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        { PK: `USER#${SUB}`, SK: 'EXPORT#01A' },
        { PK: `USER#${SUB}`, SK: 'EXPORT#01B' },
      ],
    });
    const failure = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    ddb.on(UpdateCommand).resolvesOnce({}).rejectsOnce(failure);
    await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    const updates = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'EXPORT#01A' },
      ConditionExpression: '#status = :pending',
      ExpressionAttributeValues: { ':cancelled': 'cancelled', ':pending': 'pending' },
    });
    expect(updates[0]!.UpdateExpression).toContain('REMOVE #g1, #g2');
    const query = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(query.ExpressionAttributeValues).toMatchObject({
      ':p': 'EXPORT#',
      ':pending': 'pending',
    });
  });

  it('[FR-024] cancels notifications, signs out globally, starts the purge named after the deletion id, then mails, invalidates and audits', async () => {
    await startAccountDeletion(
      SUB,
      {
        ...base,
        trigger: 'support',
        actorId: 'b0000000-6c1b-4d3e-9f7a-2b1c3d4e5f60',
        reason: 'user asked by mail',
      },
      deps(),
    );
    expect(h.cancelNotifications).toHaveBeenCalledWith(SUB);
    expect(h.signOut).toHaveBeenCalledWith('eu-west-1_TEST', SUB);
    expect(startPurge).toHaveBeenCalledWith({
      name: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      input: {
        sub: SUB,
        deletionId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
        trigger: 'support',
        requestedAt: '2026-12-22T10:00:00.000Z',
      },
    });
    expect(h.invalidate).toHaveBeenCalledWith(SUB);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'account.deletion.requested',
        actorId: 'b0000000-6c1b-4d3e-9f7a-2b1c3d4e5f60',
        targetType: 'user',
        targetId: SUB,
        reason: 'user asked by mail',
      }),
      { bestEffort: true },
    );
  });

  it('[FR-024] [FR-099] re-run: the notification cancel runs after the PROFILE transaction and before the purge starts', async () => {
    const order: string[] = [];
    ddb.on(TransactWriteCommand).callsFake(() => {
      order.push('tx');
      return {};
    });
    h.cancelNotifications.mockImplementation(() => {
      order.push('cancel');
      return Promise.resolve(3);
    });
    startPurge.mockImplementation(() => {
      order.push('purge');
      return Promise.resolve();
    });
    await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(order).toEqual(['tx', 'cancel', 'purge']);
    expect(h.cancelNotifications).toHaveBeenCalledTimes(1);
  });

  it('[FR-025] the confirmation email goes to the address read before, in the user language, with no cancel offer or date', async () => {
    await startAccountDeletion(SUB, { ...base, trigger: 'user', lang: 'fr' }, deps());
    expect(mailer.send).toHaveBeenCalledWith({
      to: 'claire@example.com',
      template: 'deletionConfirmation',
      lang: 'fr',
      params: {},
    });
  });

  it('[US-008] [FR-017] the deletion confirmation is still sent when the user turned email reminders off', async () => {
    // The flow takes no notification preference: reminders are gated in the reminder jobs only (FR-106).
    ddb.on(QueryCommand).resolves({
      Items: [{ PK: `USER#${SUB}`, SK: 'PROFILE', notify: { emailReminders: false } }],
    });
    await startAccountDeletion(SUB, { ...base, trigger: 'user', lang: 'en' }, deps());
    expect(mailer.send).toHaveBeenCalledWith({
      to: 'claire@example.com',
      template: 'deletionConfirmation',
      lang: 'en',
      params: {},
    });
  });

  it('[FR-024] StartExecution is retried once; a second failure leaves the reconciler to restart it', async () => {
    startPurge.mockRejectedValueOnce(new Error('throttled'));
    const ok = await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(startPurge).toHaveBeenCalledTimes(2);
    expect(ok.started).toBe(true);

    startPurge.mockReset().mockRejectedValue(new Error('down'));
    const still = await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(startPurge).toHaveBeenCalledTimes(2);
    expect(still.started).toBe(true);
    expect(h.audit).toHaveBeenCalledTimes(2);
  });

  it('[FR-025] a failing sign-out, notification cancel or email does not undo the committed deletion', async () => {
    h.signOut.mockRejectedValue(new Error('cognito down'));
    h.cancelNotifications.mockRejectedValue(new Error('ddb'));
    mailer.send.mockRejectedValue(new Error('ses'));
    const r = await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    expect(r.started).toBe(true);
    expect(startPurge).toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalled();
  });

  it('[NFR-014] the email address is never written to the transaction, the audit entry or the purge input', async () => {
    await startAccountDeletion(SUB, { ...base, trigger: 'user' }, deps());
    const written = JSON.stringify([items(), h.audit.mock.calls, startPurge.mock.calls]);
    expect(written).not.toContain('claire@example.com');
  });
});
