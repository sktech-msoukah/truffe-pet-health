// Tests of the worker notifications (CL-07) [US-044] [FR-126] [NFR-029]: in-app notification per outcome, the email
// skipped without a sender (OQ-1), opt-out, a configured sender, and the "never fails the worker" rule.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and vi.mock factories */
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../../pets/common.ts';
import { logger } from '../../platform/logger.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { renderImportEmail } from '../../identity/mail/templates.ts';
import { notifyImportFinished, type NotifiableOutcome } from './notify.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const SUB = '11111111-2222-4333-8444-555555555555';
const AT = new Date('2026-12-26T10:00:00.000Z');
const input = (outcome: NotifiableOutcome, reason?: 'all_files_failed') => ({
  sub: SUB,
  importId: IMPORT,
  fileCount: 3,
  outcome,
  reason,
  at: AT,
});

beforeEach(() => {
  ddb.reset();
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(GetCommand).resolves({ Item: { language: 'en', notify: { importReadyEmails: true } } });
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.restoreAllMocks();
});

const written = (): any =>
  ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems?.[0]?.Put?.Item;

describe('[FR-126] in-app notification', () => {
  it.each([
    ['ready_for_review', 'import_ready', 'notifications.import.ready'],
    [
      'partially_completed',
      'import_partially_completed',
      'notifications.import.partiallyCompleted',
    ],
    ['failed', 'import_failed', 'notifications.import.failed'],
  ] as const)('[FR-126] %s writes %s with ids and counts only', async (outcome, type, titleKey) => {
    await notifyImportFinished(
      input(outcome, outcome === 'failed' ? 'all_files_failed' : undefined),
    );
    const item = written();
    expect(item).toMatchObject({ type, titleKey, link: `/app/imports/${IMPORT}` });
    expect(Object.keys(item.params).sort()).toEqual(
      outcome === 'failed' ? ['fileCount', 'importId', 'reason'] : ['fileCount', 'importId'],
    );
  });

  it('[FR-126] a notification failure is logged by name and swallowed', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(Object.assign(new Error('secret'), { name: 'InternalServerError' }));
    const err = vi.spyOn(logger, 'error');
    await expect(notifyImportFinished(input('ready_for_review'))).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith(
      'ImportNotificationFailed',
      expect.objectContaining({ errorName: expect.any(String) }),
    );
  });
});

describe('[FR-126] email (OQ-1)', () => {
  it('[FR-126] without a sender the email is skipped before any account lookup and ImportEmailSkipped is logged', async () => {
    const info = vi.spyOn(logger, 'info');
    const getEmail = vi.fn();
    const mailer = { send: vi.fn() };
    await notifyImportFinished(input('ready_for_review'), {
      senderConfigured: () => false,
      getEmail,
      mailer,
    });
    expect(getEmail).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('ImportEmailSkipped', {
      importId: IMPORT,
      reason: 'no_sender',
    });
  });

  it('[FR-126] opted out (importReadyEmails false): no email', async () => {
    ddb.on(GetCommand).resolves({ Item: { language: 'fr', notify: { importReadyEmails: false } } });
    const mailer = { send: vi.fn() };
    await notifyImportFinished(input('ready_for_review'), {
      senderConfigured: () => true,
      getEmail: () => Promise.resolve('a@b.c'),
      mailer,
    });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it.each([
    ['ready_for_review', 'import_ready'],
    ['partially_completed', 'import_ready'],
    ['failed', 'import_failed'],
  ] as const)(
    '[FR-126] %s sends the %s template in the profile language with a link and no value',
    async (outcome, template) => {
      const mailer = { send: vi.fn().mockResolvedValue('sent') };
      await notifyImportFinished(input(outcome), {
        senderConfigured: () => true,
        getEmail: () => Promise.resolve('owner@example.org'),
        mailer,
        webBase: () => 'https://app.example.org',
      });
      const url = `https://app.example.org/app/imports/${IMPORT}`;
      expect(mailer.send).toHaveBeenCalledWith({
        to: 'owner@example.org',
        label: template,
        content: renderImportEmail(template, 'en', url),
      });
      const sent = mailer.send.mock.calls[0]![0] as { content: { text: string } };
      expect(JSON.stringify(sent.content)).toContain(url);
    },
  );

  it('[FR-126] a mailer or lookup error never fails the worker', async () => {
    const err = vi.spyOn(logger, 'error');
    await notifyImportFinished(input('failed'), {
      senderConfigured: () => true,
      getEmail: () => Promise.reject(new Error('cognito down')),
      mailer: { send: vi.fn() },
    });
    expect(err).toHaveBeenCalledWith('ImportEmailFailed', expect.any(Object));
  });

  it('[FR-126] no account address: skipped', async () => {
    const info = vi.spyOn(logger, 'info');
    const mailer = { send: vi.fn() };
    await notifyImportFinished(input('ready_for_review'), {
      senderConfigured: () => true,
      getEmail: () => Promise.resolve(undefined),
      mailer,
    });
    expect(mailer.send).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('ImportEmailSkipped', {
      importId: IMPORT,
      reason: 'no_address',
    });
  });
});
