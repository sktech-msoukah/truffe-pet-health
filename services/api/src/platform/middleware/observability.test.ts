// Tracer and Metrics wiring of withPlatform / httpHandler [PFR-015] [NFR-029] (plan amendment "Observability gap").
// Real tracing and metrics stay off in unit tests (vitest.config.ts: POWERTOOLS_TRACE_ENABLED=false,
// POWERTOOLS_METRICS_DISABLED=true); the wiring is checked with spies and a fake enabled tracer.
import { Metrics } from '@aws-lambda-powertools/metrics';
import type { Tracer } from '@aws-lambda-powertools/tracer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../errors.ts';
import { ok } from '../http.ts';
import {
  EMPTY_METRICS_WARNING,
  createLogger,
  createMetrics,
  metrics as platformMetrics,
  metricsDiagnosticsLogger,
  tracer as platformTracer,
} from '../logger.ts';
import { asStructured, jwtEvent, lambdaContext, publicEvent } from './fixtures.test-helpers.ts';
import {
  CAPTURE_COLD_START_METRIC,
  CAPTURE_RESPONSE_IN_TRACE,
  httpHandler,
  withPlatform,
} from './index.ts';
import { captureLogs, type LogCapture } from './log-capture.test-helpers.ts';

/** Fake tracer reporting tracing as enabled, recording the segment lifecycle in `calls`. */
const fakeTracer = (calls: string[]) => {
  const handlerSegment = { name: '## handler', close: vi.fn(() => calls.push('tracer:close')) };
  const lambdaSegment = { addNewSubsegment: vi.fn(() => handlerSegment) };
  let current: unknown = lambdaSegment;
  const tracer = {
    isTracingEnabled: vi.fn(() => true),
    getSegment: vi.fn(() => current),
    setSegment: vi.fn((segment: unknown) => {
      current = segment;
    }),
    annotateColdStart: vi.fn(() => calls.push('tracer:open')),
    addServiceNameAnnotation: vi.fn(),
    addResponseAsMetadata: vi.fn(),
    addErrorAsMetadata: vi.fn(),
  };
  return { tracer, handlerSegment, asTracer: tracer as unknown as Tracer };
};

const spiedMetrics = (calls: string[]) => {
  const metrics = createMetrics('api-platform', createLogger());
  const coldStart = vi.spyOn(metrics, 'captureColdStartMetric').mockImplementation(() => {
    calls.push('metrics:coldStart');
  });
  vi.spyOn(metrics, 'publishStoredMetrics').mockImplementation(() => {
    calls.push('metrics:publish');
    return metrics;
  });
  return { metrics, coldStart };
};

describe('withPlatform observability', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
    vi.restoreAllMocks();
  });

  it('[PFR-015] [NFR-029] opens the trace first and closes it last, flushing metrics inside it', async () => {
    const calls: string[] = [];
    const { tracer, handlerSegment, asTracer } = fakeTracer(calls);
    const { metrics, coldStart } = spiedMetrics(calls);
    const handler = withPlatform(
      () => {
        calls.push('handler');
        return ok({ ok: true });
      },
      { logger: createLogger(), tracer: asTracer, metrics },
    );
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(200);
    expect(calls).toEqual([
      'tracer:open',
      'metrics:coldStart',
      'handler',
      'metrics:publish',
      'tracer:close',
    ]);
    expect(tracer.addServiceNameAnnotation).toHaveBeenCalledOnce();
    expect(handlerSegment.close).toHaveBeenCalledOnce();
    expect(coldStart).toHaveBeenCalledWith('truffe-pet-health-dev-api-platform');
  });

  it('[PFR-015] [NFR-029] never adds the response to the trace (it may hold personal data)', async () => {
    const { tracer, asTracer } = fakeTracer([]);
    const handler = withPlatform(() => ok({ email: 'jane.doe@example.org' }), {
      logger: createLogger(),
      tracer: asTracer,
      metrics: spiedMetrics([]).metrics,
    });
    await handler(publicEvent(), lambdaContext());
    expect(CAPTURE_RESPONSE_IN_TRACE).toBe(false);
    expect(tracer.addResponseAsMetadata).not.toHaveBeenCalled();
  });

  it('[PFR-015] [NFR-029] on error: error response, metrics flushed and trace closed', async () => {
    const calls: string[] = [];
    const { tracer, asTracer } = fakeTracer(calls);
    const { metrics } = spiedMetrics(calls);
    const handler = httpHandler({ logger: createLogger(), tracer: asTracer, metrics }, () => {
      throw new NotFoundError();
    });
    const result = asStructured(await handler(jwtEvent(), lambdaContext()));
    expect(result.statusCode).toBe(404);
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    expect(tracer.addErrorAsMetadata).toHaveBeenCalledOnce();
    expect(calls.slice(-2)).toEqual(['metrics:publish', 'tracer:close']);
  });

  it('[PFR-015] [NFR-029] uses the platform Tracer and Metrics singletons by default, disabled in tests', async () => {
    const tracingEnabled = vi.spyOn(platformTracer, 'isTracingEnabled');
    const publish = vi.spyOn(platformMetrics, 'publishStoredMetrics');
    const handler = withPlatform(() => ok({}), { logger: createLogger() });
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(200);
    expect(tracingEnabled).toHaveBeenCalled();
    expect(tracingEnabled).toHaveReturnedWith(false);
    expect(publish).toHaveBeenCalledOnce();
    expect(process.env.POWERTOOLS_METRICS_DISABLED).toBe('true');
    expect(CAPTURE_COLD_START_METRIC).toBe(true);
    // No EMF blob nor plain-text Powertools warning reaches stdout/stderr in tests.
    expect(() => logs.lines()).not.toThrow();
    expect(logs.raw()).not.toContain('_aws');
  });
});

describe('metricsDiagnosticsLogger', () => {
  it('[PFR-015] [NFR-029] downgrades the empty-metrics warning to debug and keeps the others', () => {
    const log = createLogger();
    const debug = vi.spyOn(log, 'debug').mockImplementation(() => undefined);
    const info = vi.spyOn(log, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const diagnostics = metricsDiagnosticsLogger(log);
    diagnostics.warn(
      `${EMPTY_METRICS_WARNING}. The cold-start metric may be published if enabled.`,
    );
    diagnostics.warn('Namespace should be defined, default used');
    diagnostics.debug('d', 1);
    diagnostics.info('i');
    diagnostics.error('e');
    expect(debug).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Namespace should be defined, default used');
    expect(debug).toHaveBeenCalledWith('d 1');
    expect(info).toHaveBeenCalledWith('i');
    expect(error).toHaveBeenCalledWith('e');
    vi.restoreAllMocks();
  });

  it('[PFR-015] [NFR-029] createMetrics routes Powertools diagnostics through the given logger', () => {
    const log = createLogger();
    const debug = vi.spyOn(log, 'debug').mockImplementation(() => undefined);
    const metrics = createMetrics('api-platform', log);
    expect(metrics).toBeInstanceOf(Metrics);
    metrics.publishStoredMetrics();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining(EMPTY_METRICS_WARNING));
    vi.restoreAllMocks();
  });
});
