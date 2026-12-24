// Mailer (plan D9, CL-10): best-effort transactional emails through SES v2 `SendEmail`.
// Never throws and never fails the user flow: every problem becomes a log event + a metric.
//   - no sender configured (dev without domain or fallback address) -> `SecurityEmailSkipped`
//   - recipient outside a non-empty `EMAIL_ALLOW_LIST` (dev)          -> `SecurityEmailSkipped`
//   - SES rejection, throttle, timeout                                -> `SecurityEmailFailed`
// The recipient address is never logged.
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { MetricUnit } from '@aws-lambda-powertools/metrics';
import { logger as platformLogger, metrics as platformMetrics } from '../../platform/logger.ts';
import {
  renderEmail,
  type EmailParams,
  type EmailTemplateName,
  type RenderedEmail,
} from './templates.ts';

/** Empty strings count as missing (SSM parameters may hold ''). */
const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : 'UnknownError');

/** True when the service answered (an HTTP status is on the error); a timeout or network error has none. */
const answeredBySes = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const status = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode;
  return typeof status === 'number' && status >= 400;
};

export const SES_TIMEOUT_MS = 2000;
export const SENDER_DISPLAY_NAME = 'Truffe';

export type MailOutcome = 'sent' | 'skipped' | 'failed';

interface SendEmailBase {
  readonly to: string;
  /** Extra message headers (SES v2 `Content.Simple.Headers`), e.g. `List-Unsubscribe` (RFC 8058). */
  readonly headers?: Readonly<Record<string, string>>;
  /** SES message tags (`EmailTags`), e.g. `kind` and `env`. */
  readonly tags?: Readonly<Record<string, string>>;
}

/** A catalogue template of the `email` namespace (001/002 transactional emails). */
export interface TemplateEmailRequest extends SendEmailBase {
  readonly template: EmailTemplateName;
  readonly lang: string;
  readonly params?: EmailParams;
}

/** Content rendered by the caller (004 `notifications/templates.ts`); `label` is logged instead of a template name. */
export interface RenderedEmailRequest extends SendEmailBase {
  readonly label: string;
  readonly content: RenderedEmail;
}

export type SendEmailRequest = TemplateEmailRequest | RenderedEmailRequest;

export interface Mailer {
  send(request: SendEmailRequest): Promise<MailOutcome>;
}

/**
 * Detailed result of a send (004 sender, data-model 2.4 F-06). `failed.answered` is true only when SES (or the
 * configuration read, before any SES call) answered with an error, so nothing was sent and a retry is safe. A
 * timeout, a network error or any unknown outcome after the call is `answered: false`: the email may have been
 * accepted, so the caller must never resend it.
 */
export type MailDelivery =
  | { readonly outcome: 'sent'; readonly messageId: string | undefined }
  | { readonly outcome: 'skipped'; readonly reason: 'NO_SENDER' | 'NOT_ALLOW_LISTED' }
  | { readonly outcome: 'failed'; readonly answered: boolean; readonly errorName: string };

export interface DetailedMailer extends Mailer {
  deliver(request: SendEmailRequest): Promise<MailDelivery>;
}

interface LogSink {
  info(message: string, extra?: Record<string, unknown>): void;
  warn(message: string, extra?: Record<string, unknown>): void;
}
interface MetricSink {
  addMetric(name: string, unit: typeof MetricUnit.Count, value: number): void;
}

export interface MailerOptions {
  readonly ses?: SESv2Client;
  readonly ssm?: SSMClient;
  readonly logger?: LogSink;
  readonly metrics?: MetricSink;
  /** Defaults to `process.env` (read once at creation). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

interface SenderConfig {
  readonly fromEmail: string | undefined;
  readonly configurationSet: string | undefined;
}

/** Parses `EMAIL_ALLOW_LIST` (comma separated, case-insensitive). Empty means everyone. */
export const parseAllowList = (raw: string | undefined): ReadonlySet<string> =>
  new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );

export function createMailer(options: MailerOptions = {}): DetailedMailer {
  const env = options.env ?? process.env;
  const log = options.logger ?? platformLogger;
  const metrics = options.metrics ?? platformMetrics;
  const timeoutMs = options.timeoutMs ?? SES_TIMEOUT_MS;
  const allowList = parseAllowList(env.EMAIL_ALLOW_LIST);
  const fromParam = env.MESSAGING_FROM_EMAIL_PARAM;
  const setParam = env.MESSAGING_CONFIGURATION_SET_PARAM;
  let ses = options.ses;
  let ssm = options.ssm;
  let configPromise: Promise<SenderConfig> | undefined;

  const count = (name: string): void => {
    try {
      metrics.addMetric(name, MetricUnit.Count, 1);
    } catch {
      // metrics must never break the flow
    }
  };

  const skip = (template: string, reason: string): MailOutcome => {
    log.info('SecurityEmailSkipped', { event: 'SecurityEmailSkipped', template, reason });
    count('SecurityEmailSkipped');
    return 'skipped';
  };

  const fail = (template: string, error: unknown): MailOutcome => {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    log.warn('SecurityEmailFailed', { event: 'SecurityEmailFailed', template, errorName });
    count('SecurityEmailFailed');
    return 'failed';
  };

  /** Reads the Messaging SSM parameters once per execution environment. */
  const loadConfig = async (): Promise<SenderConfig> => {
    const names = [fromParam, setParam].filter((n): n is string => n !== undefined && n !== '');
    if (fromParam === undefined || fromParam === '')
      return { fromEmail: undefined, configurationSet: undefined };
    ssm ??= new SSMClient({});
    const out = await ssm.send(new GetParametersCommand({ Names: names }));
    const byName = new Map((out.Parameters ?? []).map((p) => [p.Name, p.Value]));
    return {
      fromEmail: nonEmpty(byName.get(fromParam)),
      configurationSet: setParam === undefined ? undefined : nonEmpty(byName.get(setParam)),
    };
  };

  const config = (): Promise<SenderConfig> => {
    configPromise ??= loadConfig().catch((error: unknown) => {
      configPromise = undefined; // retry on the next call
      throw error;
    });
    return configPromise;
  };

  const deliver = async (request: SendEmailRequest): Promise<MailDelivery> => {
    const { to, headers, tags } = request;
    const template = 'content' in request ? request.label : request.template;
    let cfg: SenderConfig;
    try {
      cfg = await config();
    } catch (error) {
      // Before any SES call: nothing was sent.
      fail(template, error);
      return { outcome: 'failed', answered: true, errorName: nameOf(error) };
    }
    if (cfg.fromEmail === undefined) {
      skip(template, 'NO_SENDER');
      return { outcome: 'skipped', reason: 'NO_SENDER' };
    }
    if (allowList.size > 0 && !allowList.has(to.trim().toLowerCase())) {
      skip(template, 'NOT_ALLOW_LISTED');
      return { outcome: 'skipped', reason: 'NOT_ALLOW_LISTED' };
    }
    try {
      const mail =
        'content' in request
          ? request.content
          : renderEmail(request.template, request.lang, request.params);
      ses ??= new SESv2Client({});
      const out = await ses.send(
        new SendEmailCommand({
          FromEmailAddress: `${SENDER_DISPLAY_NAME} <${cfg.fromEmail}>`,
          Destination: { ToAddresses: [to] },
          ConfigurationSetName: cfg.configurationSet,
          ...(tags === undefined || Object.keys(tags).length === 0
            ? {}
            : { EmailTags: Object.entries(tags).map(([Name, Value]) => ({ Name, Value })) }),
          Content: {
            Simple: {
              ...(headers === undefined || Object.keys(headers).length === 0
                ? {}
                : { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })) }),
              Subject: { Data: mail.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: mail.text, Charset: 'UTF-8' },
                Html: { Data: mail.html, Charset: 'UTF-8' },
              },
            },
          },
        }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
      log.info('SecurityEmailSent', { event: 'SecurityEmailSent', template });
      return { outcome: 'sent', messageId: out?.MessageId };
    } catch (error) {
      fail(template, error);
      return { outcome: 'failed', answered: answeredBySes(error), errorName: nameOf(error) };
    }
  };

  return {
    deliver,
    async send(request) {
      const result = await deliver(request);
      return result.outcome;
    },
  };
}

let shared: DetailedMailer | undefined;
/** Lazily created module-level mailer (one per execution environment). */
export const getMailer = (): Mailer => (shared ??= createMailer());
/** Same instance as `getMailer`, with the detailed `deliver` used by the 004 sender. */
export const getDetailedMailer = (): DetailedMailer => (shared ??= createMailer());
