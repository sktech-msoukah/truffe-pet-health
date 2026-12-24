// Powertools Logger / Tracer / Metrics singletons of the API Lambdas [PFR-015] [NFR-029].
// Created once per execution environment (outside the handler). The correlation id is set per request
// by the correlation-id middleware (T045) through `logger.setCorrelationId()`.
//
// PII-free defaults (skill §5, plan D16): the request event is never logged (`LOG_EVENT = false`), and every
// log item goes through `redactPii`, which masks the value of any key listed in `PII_LOG_KEYS` at any depth
// (headers, claims, nested objects), whatever the case or separator (`Authorization`, `x-api-key`, `id_token`).
import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics } from '@aws-lambda-powertools/metrics';
import { Tracer } from '@aws-lambda-powertools/tracer';

/** Application name, the value of the `app` key on every log line. */
export const APP_NAME = 'truffe-pet-health';

/** Default service name when `POWERTOOLS_SERVICE_NAME` is not set (the CDK sets it per function, PFR-014). */
export const DEFAULT_SERVICE_NAME = 'api-platform';

/** Replacement value of redacted keys. */
export const REDACTED = '[REDACTED]';

/** Never log the incoming API Gateway event: it carries the bearer token, IP address and user agent. */
export const LOG_EVENT = false;

/**
 * Keys whose values are personal data, secrets or tokens, normalised (lower case, letters and digits only).
 * Matching is done on the normalised key, so `Authorization`, `x-api-key`, `id_token` and `idToken` all match.
 * Generic keys such as `name`, `code` or `message` are deliberately absent: Powertools formats errors as
 * `{ name, location, message, stack }` and application error codes must stay readable. Log personal
 * data under no key at all; this list is a safety net, not a licence.
 */
export const PII_LOG_KEYS: readonly string[] = [
  // credentials and tokens
  'authorization',
  'cookie',
  'setcookie',
  'xapikey',
  'token',
  'accesstoken',
  'idtoken',
  'refreshtoken',
  'password',
  'secret',
  'clientsecret',
  'codeverifier',
  // identity and contact data (Cognito standard attributes)
  'email',
  'phone',
  'phonenumber',
  'fullname',
  'displayname',
  'givenname',
  'familyname',
  'nickname',
  'username',
  'cognitousername',
  'address',
  'birthdate',
  // network identifiers (plan D16)
  'sourceip',
  'ip',
  'useragent',
  'xforwardedfor',
  // pet data (CL-20)
  // (bare `name` stays readable: Powertools error objects use it; error item images are stripped by the error handler)
  'confirmname',
  'petname',
  'identificationnumber',
  'passportnumber',
  'passportid',
  'notes',
  'note',
  'breed',
  'colour',
  'color',
  // free-form request or response payloads (may hold health data)
  'body',
];

const PII_KEY_SET = new Set(PII_LOG_KEYS);

/** Normalises a key for matching: lower case, letters and digits only. */
export const normaliseLogKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when the value of `key` must never reach the logs. */
export const isPiiLogKey = (key: string): boolean => PII_KEY_SET.has(normaliseLogKey(key));

/**
 * JSON replacer used by the Logger: masks PII keys. The log item's own keys (`message`, `level`,
 * `service`, `correlation_id`, ...) are not in the list and stay untouched.
 */
export const redactPii = (key: string, value: unknown): unknown =>
  key !== '' && value !== undefined && isPiiLogKey(key) ? REDACTED : value;

export interface PlatformLoggerOptions {
  serviceName?: string;
  env?: string;
  version?: string;
}

/** Builds a Logger with the platform defaults. Used by the singleton and by tests. */
export const createLogger = (options: PlatformLoggerOptions = {}): Logger => {
  const env = options.env ?? process.env.APP_ENV ?? 'local';
  const version = options.version ?? process.env.APP_VERSION ?? 'local';
  return new Logger({
    serviceName: options.serviceName ?? process.env.POWERTOOLS_SERVICE_NAME ?? DEFAULT_SERVICE_NAME,
    persistentKeys: { app: APP_NAME, env, version },
    jsonReplacerFn: redactPii,
  });
};

/** Builds a Tracer (HTTPS calls captured, responses not captured: they may hold personal data). */
export const createTracer = (serviceName?: string): Tracer =>
  new Tracer({
    serviceName: serviceName ?? process.env.POWERTOOLS_SERVICE_NAME ?? DEFAULT_SERVICE_NAME,
    captureHTTPsRequests: true,
  });

/** Prefix of the warning Powertools Metrics emits on every flush without application metrics. */
export const EMPTY_METRICS_WARNING = 'No application metrics to publish';

type MetricsDiagnosticsLogger = NonNullable<
  NonNullable<ConstructorParameters<typeof Metrics>[0]>['logger']
>;

const asText = (content: unknown[]): string => content.map((item) => String(item)).join(' ');

/**
 * Routes the Metrics diagnostics through a platform Logger (structured JSON, PII redaction, correlation id)
 * instead of plain-text console lines. The "no application metrics" warning is expected on routes that emit
 * none (health, whoami) and is downgraded to debug so it does not add a WARN line to every request.
 */
export const metricsDiagnosticsLogger = (log: Logger): MetricsDiagnosticsLogger => ({
  debug: (...content: unknown[]) => log.debug(asText(content)),
  info: (...content: unknown[]) => log.info(asText(content)),
  warn: (...content: unknown[]) => {
    const text = asText(content);
    if (text.startsWith(EMPTY_METRICS_WARNING)) log.debug(text);
    else log.warn(text);
  },
  error: (...content: unknown[]) => log.error(asText(content)),
});

/**
 * Builds a Metrics instance. The namespace comes from `POWERTOOLS_METRICS_NAMESPACE`
 * (`Truffe/<env>/<context>`, PFR-014). Default dimensions hold the env only: never a user id.
 * Diagnostics go through `diagnostics` (default: a platform Logger, see `metricsDiagnosticsLogger`).
 */
export const createMetrics = (serviceName?: string, diagnostics?: Logger): Metrics => {
  const name = serviceName ?? process.env.POWERTOOLS_SERVICE_NAME ?? DEFAULT_SERVICE_NAME;
  return new Metrics({
    serviceName: name,
    defaultDimensions: { env: process.env.APP_ENV ?? 'local' },
    logger: metricsDiagnosticsLogger(diagnostics ?? createLogger({ serviceName: name })),
  });
};

export const logger: Logger = createLogger();
export const tracer: Tracer = createTracer();
export const metrics: Metrics = createMetrics(undefined, logger);
