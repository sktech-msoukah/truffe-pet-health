// `deliver` of the mailer: the detailed outcome used by the 004 sender [NFR-006] (data-model 2.4, T002 F-06).
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { MessageRejected, SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMailer } from './mailer.ts';

const sesMock = mockClient(SESv2Client);
const ssmMock = mockClient(SSMClient);
const FROM = '/p/dev/messaging/from-email';
const env = { MESSAGING_FROM_EMAIL_PARAM: FROM };
const sinks = () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
  metrics: { addMetric: vi.fn() },
});
const request = {
  to: 'owner@example.com',
  label: 'reminder',
  content: { subject: 's', text: 't', html: '<p>h</p>' },
};

beforeEach(() => {
  sesMock.reset();
  ssmMock.reset();
  ssmMock
    .on(GetParametersCommand)
    .resolves({ Parameters: [{ Name: FROM, Value: 'no-reply@example.test' }] });
});

describe('mailer.deliver', () => {
  it('[NFR-006] returns the SES message id when sent', async () => {
    sesMock.on(SendEmailCommand).resolves({ MessageId: 'abc' });
    const mailer = createMailer({ env, ...sinks() });
    expect(await mailer.deliver(request)).toEqual({ outcome: 'sent', messageId: 'abc' });
    expect(await mailer.send(request)).toBe('sent');
  });

  it('[FR-101] names the skip reason: NO_SENDER and NOT_ALLOW_LISTED', async () => {
    expect(await createMailer({ env: {}, ...sinks() }).deliver(request)).toEqual({
      outcome: 'skipped',
      reason: 'NO_SENDER',
    });
    const listed = createMailer({
      env: { ...env, EMAIL_ALLOW_LIST: 'dev@example.com' },
      ...sinks(),
    });
    expect(await listed.deliver(request)).toEqual({
      outcome: 'skipped',
      reason: 'NOT_ALLOW_LISTED',
    });
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
  });

  it('[NFR-006] [F-06] an SES error response is `answered`: safe to retry', async () => {
    sesMock
      .on(SendEmailCommand)
      .rejects(new MessageRejected({ message: 'no', $metadata: { httpStatusCode: 400 } }));
    const out = await createMailer({ env, ...sinks() }).deliver(request);
    expect(out).toEqual({ outcome: 'failed', answered: true, errorName: 'MessageRejected' });
  });

  it('[NFR-006] [F-06] a timeout or network error is NOT answered: the email may have been accepted', async () => {
    sesMock
      .on(SendEmailCommand)
      .rejects(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const out = await createMailer({ env, ...sinks() }).deliver(request);
    expect(out).toEqual({ outcome: 'failed', answered: false, errorName: 'TimeoutError' });
  });

  it('[NFR-006] a configuration read failure happens before any SES call: answered', async () => {
    ssmMock.reset();
    ssmMock.on(GetParametersCommand).rejects(new Error('ssm down'));
    const out = await createMailer({ env, ...sinks() }).deliver(request);
    expect(out).toMatchObject({ outcome: 'failed', answered: true });
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
  });
});
