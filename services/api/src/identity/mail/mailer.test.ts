import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { MessageRejected, SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMailer, parseAllowList } from './mailer.ts';
import { EMAIL_TEMPLATE_NAMES, escapeHtml, renderEmail } from './templates.ts';

const sesMock = mockClient(SESv2Client);
const ssmMock = mockClient(SSMClient);

const FROM = '/p/dev/messaging/from-email';
const SET = '/p/dev/messaging/configuration-set-name';
const baseEnv = { MESSAGING_FROM_EMAIL_PARAM: FROM, MESSAGING_CONFIGURATION_SET_PARAM: SET };

const makeSinks = () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
  metrics: { addMetric: vi.fn() },
});

const withSender = (): void => {
  ssmMock.on(GetParametersCommand).resolves({
    Parameters: [
      { Name: FROM, Value: 'no-reply@example.test' },
      { Name: SET, Value: 'cfg-set' },
    ],
  });
  sesMock.on(SendEmailCommand).resolves({ MessageId: 'm1' });
};

beforeEach(() => {
  sesMock.reset();
  ssmMock.reset();
});

describe('templates', () => {
  const params = {
    code: '123456',
    date: '01/01/2026',
    time: '10:00',
    document: 'CGU',
    version: '2',
    url: '/app/settings/privacy?export=e1',
  };

  it.each(EMAIL_TEMPLATE_NAMES.flatMap((t) => [[t, 'fr'] as const, [t, 'en'] as const]))(
    '[FR-034] renders %s in %s with subject, text and html',
    (template, lang) => {
      const mail = renderEmail(template, lang, params);
      expect(mail.subject.length).toBeGreaterThan(0);
      expect(mail.text).not.toMatch(/\{\w+\}/);
      expect(mail.html).toContain(`<html lang="${lang}">`);
      expect(mail.html).not.toMatch(/<img|<a |https?:\/\//);
    },
  );

  it('[FR-034] FR and EN differ and unknown language falls back to French', () => {
    const fr = renderEmail('verification', 'fr', params);
    const en = renderEmail('verification', 'en', params);
    expect(fr.subject).not.toBe(en.subject);
    expect(en.text).toContain('123456');
    expect(renderEmail('verification', 'de', params).subject).toBe(fr.subject);
  });

  it('[FR-005] escapes HTML in values', () => {
    const mail = renderEmail('verification', 'en', { code: '<script>"x"&</script>' });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;&quot;x&quot;&amp;&lt;/script&gt;');
    expect(escapeHtml(`'`)).toBe('&#39;');
  });
});

describe('mailer', () => {
  it('[FR-009] sends via SES v2 with sender, configuration set, text and html', async () => {
    withSender();
    const s = makeSinks();
    const mailer = createMailer({ env: baseEnv, ...s });
    const outcome = await mailer.send({
      to: 'a@example.test',
      template: 'passwordChanged',
      lang: 'fr',
      params: { date: '01/01/2026', time: '10:00' },
    });
    expect(outcome).toBe('sent');
    const input = sesMock.commandCalls(SendEmailCommand)[0]!.args[0].input;
    expect(input.FromEmailAddress).toContain('no-reply@example.test');
    expect(input.ConfigurationSetName).toBe('cfg-set');
    expect(input.Destination?.ToAddresses).toEqual(['a@example.test']);
    expect(input.Content?.Simple?.Body?.Text?.Data).toBeTruthy();
    expect(input.Content?.Simple?.Body?.Html?.Data).toBeTruthy();
  });

  it('[FR-012] reads SSM once per mailer (cold start)', async () => {
    withSender();
    const mailer = createMailer({ env: baseEnv, ...makeSinks() });
    const req = {
      to: 'a@example.test',
      template: 'mfaEnabled',
      lang: 'en',
      params: { date: 'd', time: 't' },
    } as const;
    await mailer.send(req);
    await mailer.send(req);
    expect(ssmMock.commandCalls(GetParametersCommand)).toHaveLength(1);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(2);
  });

  it('[FR-034] skips with SecurityEmailSkipped when no sender parameter is configured', async () => {
    const s = makeSinks();
    const outcome = await createMailer({ env: {}, ...s }).send({
      to: 'a@example.test',
      template: 'signUpAttempt',
      lang: 'fr',
    });
    expect(outcome).toBe('skipped');
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
    expect(s.logger.info).toHaveBeenCalledWith(
      'SecurityEmailSkipped',
      expect.objectContaining({ reason: 'NO_SENDER' }),
    );
  });

  it('[FR-034] skips when the SSM parameter has no value', async () => {
    ssmMock.on(GetParametersCommand).resolves({ Parameters: [], InvalidParameters: [FROM] });
    const outcome = await createMailer({ env: baseEnv, ...makeSinks() }).send({
      to: 'a@example.test',
      template: 'resend',
      lang: 'fr',
      params: { code: '1' },
    });
    expect(outcome).toBe('skipped');
  });

  it('[FR-005] skips recipients outside a non-empty EMAIL_ALLOW_LIST, sends to listed ones', async () => {
    withSender();
    const mailer = createMailer({
      env: { ...baseEnv, EMAIL_ALLOW_LIST: ' Ok@Example.test, b@example.test' },
      ...makeSinks(),
    });
    expect(
      await mailer.send({ to: 'other@example.test', template: 'signUpAttempt', lang: 'fr' }),
    ).toBe('skipped');
    expect(
      await mailer.send({ to: 'ok@example.test', template: 'signUpAttempt', lang: 'fr' }),
    ).toBe('sent');
    expect(parseAllowList('')).toEqual(new Set());
  });

  it('[FR-015] returns failed (never throws) on MessageRejected and logs no PII', async () => {
    withSender();
    sesMock
      .on(SendEmailCommand)
      .rejects(new MessageRejected({ message: 'rejected for secret@example.test', $metadata: {} }));
    const s = makeSinks();
    const outcome = await createMailer({ env: baseEnv, ...s }).send({
      to: 'secret@example.test',
      template: 'passwordResetDone',
      lang: 'en',
      params: { date: 'd', time: 't' },
    });
    expect(outcome).toBe('failed');
    expect(s.logger.warn).toHaveBeenCalledWith(
      'SecurityEmailFailed',
      expect.objectContaining({ errorName: 'MessageRejected' }),
    );
    expect(s.metrics.addMetric).toHaveBeenCalledWith('SecurityEmailFailed', expect.anything(), 1);
    const logged = JSON.stringify([s.logger.info.mock.calls, s.logger.warn.mock.calls]);
    expect(logged).not.toContain('secret@example.test');
    expect(logged).not.toContain('123456');
  });

  it('[FR-034] returns failed on throttling and on SSM errors, then retries SSM next call', async () => {
    ssmMock
      .on(GetParametersCommand)
      .rejectsOnce(new Error('boom'))
      .resolves({ Parameters: [{ Name: FROM, Value: 'n@example.test' }] });
    sesMock
      .on(SendEmailCommand)
      .rejectsOnce(Object.assign(new Error('slow'), { name: 'TooManyRequestsException' }))
      .resolves({});
    const mailer = createMailer({ env: baseEnv, ...makeSinks() });
    const req = {
      to: 'a@example.test',
      template: 'resend',
      lang: 'fr',
      params: { code: '1' },
    } as const;
    expect(await mailer.send(req)).toBe('failed');
    expect(await mailer.send(req)).toBe('failed');
    expect(await mailer.send(req)).toBe('sent');
  });
});

describe('[FR-103] mailer headers, tags and rendered content', () => {
  const content = { subject: 'S', text: 'T', html: '<p>H</p>' };

  it('[FR-103] passes Simple.Headers and EmailTags to SES for a rendered email', async () => {
    withSender();
    const mailer = createMailer({ env: baseEnv, ...makeSinks() });
    const outcome = await mailer.send({
      to: 'a@b.fr',
      label: 'reminder',
      content,
      headers: {
        'List-Unsubscribe': '<https://api.test/v1/email/unsubscribe?t=x>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      tags: { kind: 'reminder', env: 'dev' },
    });
    expect(outcome).toBe('sent');
    const input = sesMock.commandCalls(SendEmailCommand)[0]?.args[0].input;
    expect(input?.Content?.Simple?.Headers).toEqual([
      { Name: 'List-Unsubscribe', Value: '<https://api.test/v1/email/unsubscribe?t=x>' },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ]);
    expect(input?.EmailTags).toEqual([
      { Name: 'kind', Value: 'reminder' },
      { Name: 'env', Value: 'dev' },
    ]);
    expect(input?.Content?.Simple?.Subject?.Data).toBe('S');
    expect(input?.Content?.Simple?.Body?.Html?.Data).toBe('<p>H</p>');
    expect(input?.ConfigurationSetName).toBe('cfg-set');
  });

  it('[FR-106] leaves Headers and EmailTags out for transactional template emails', async () => {
    withSender();
    const mailer = createMailer({ env: baseEnv, ...makeSinks() });
    await mailer.send({
      to: 'a@b.fr',
      template: EMAIL_TEMPLATE_NAMES[0]!,
      lang: 'fr',
      params: { code: '1', date: 'd', time: 't', document: 'D', version: '1', url: '/u' },
    });
    const input = sesMock.commandCalls(SendEmailCommand)[0]?.args[0].input;
    expect(input).toBeDefined();
    expect(input?.Content?.Simple).not.toHaveProperty('Headers');
    expect(input).not.toHaveProperty('EmailTags');
  });

  it('[FR-107] keeps the skipped outcome when no sender is configured (OQ-1)', async () => {
    const sinks = makeSinks();
    const mailer = createMailer({ env: {}, ...sinks });
    const outcome = await mailer.send({
      to: 'a@b.fr',
      label: 'reminder',
      content,
      headers: { 'X-A': 'b' },
    });
    expect(outcome).toBe('skipped');
    expect(sinks.logger.info).toHaveBeenCalledWith(
      'SecurityEmailSkipped',
      expect.objectContaining({ template: 'reminder', reason: 'NO_SENDER' }),
    );
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
  });

  it('[FR-107] returns failed on an SES rejection of a rendered email', async () => {
    withSender();
    sesMock.on(SendEmailCommand).rejects(new MessageRejected({ message: 'no', $metadata: {} }));
    const mailer = createMailer({ env: baseEnv, ...makeSinks() });
    expect(await mailer.send({ to: 'a@b.fr', label: 'digest', content })).toBe('failed');
  });
});
