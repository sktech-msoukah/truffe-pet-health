// `api-reports` handler (011, T014) [US-059] [FR-177] [FR-180] [NFR-010] [NFR-011]: routing, guards, rate limit (fail
// closed), binary response with the real PDFKit and fonts, 4 MB guard, 12 s budget, logs without personal data.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../platform/errors.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { logger } from '../platform/logger.ts';
import type { SummaryModel } from './model.ts';
import { fullData, OWNER_NAME, OWNER_PHONE } from './fixtures/summary-data.ts';

const h = vi.hoisted(() => ({
  load: vi.fn(),
  render: undefined as undefined | (() => Promise<Uint8Array>),
}));
vi.mock('./data.ts', () => ({ loadSummaryData: h.load }));
vi.mock('./pdf/document.ts', async (importOriginal) => {
  const actual = await importOriginal<{
    renderSummaryPdf: (model: SummaryModel, options?: object) => Promise<Uint8Array>;
  }>();
  return {
    ...actual,
    renderSummaryPdf: (model: SummaryModel, options?: object) =>
      h.render === undefined ? actual.renderSummaryPdf(model, options) : h.render(),
  };
});

import {
  handler,
  registerReportsRoutes,
  routes,
  setRenderBudgetMs,
  SUMMARY_RATE_LIMIT_OPTIONS,
  summaryRateLimitFromEnv,
} from './handler.ts';

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const PATH = `/v1/pets/${PET}/summary`;
const ddb = mockClient(DynamoDBDocumentClient);

const call = (
  body: unknown,
  opts: { path?: string; headers?: Record<string, string>; raw?: string } = {},
) =>
  handler(
    jwtEvent({
      method: 'POST',
      path: opts.path ?? PATH,
      headers: opts.headers ?? {},
      body: opts.raw ?? JSON.stringify(body),
    }),
    lambdaContext(),
  ).then(asStructured);

const valid = { language: 'en', sections: ['vaccinations', 'conditions', 'contacts'] };

beforeEach(() => {
  ddb.reset();
  h.load.mockReset().mockResolvedValue(fullData());
  h.render = undefined;
  clearSessionCache();
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setRenderBudgetMs();
});

describe('api-reports: contract', () => {
  it('[NFR-010] routes exactly POST /v1/pets/{petId}/summary and exposes the bundle marker', () => {
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /v1/pets/{petId}/summary']);
    expect(registerReportsRoutes()).toBe('reports.routes-registered');
  });

  it('[NFR-011] the limit is summary-pdf-sub, 20 per hour per account, fail closed', () => {
    expect(SUMMARY_RATE_LIMIT_OPTIONS).toMatchObject({
      scope: 'summary-pdf-sub',
      key: 'sub',
      limit: 20,
      windowSec: 3600,
      failOpen: false,
    });
  });

  it('[NFR-011] SUMMARY_RATE_LIMIT_PER_HOUR overrides the limit; invalid values fall back to 20', () => {
    expect(summaryRateLimitFromEnv('5')).toBe(5);
    for (const bad of [undefined, '', 'abc', '0', '-3', '2.5', '1e3', '999999999']) {
      expect(summaryRateLimitFromEnv(bad)).toBe(20);
    }
  });

  it('[NFR-010] 401 without a JWT, 405 with another method, 404 on an unknown path', async () => {
    const res = asStructured(
      await handler(publicEvent({ method: 'POST', path: PATH, body: '{}' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(401);
    const get = asStructured(
      await handler(jwtEvent({ method: 'GET', path: PATH }), lambdaContext()),
    );
    expect(get.statusCode).toBe(405);
    expect((await call(valid, { path: `/v1/pets/${PET}/nope` })).statusCode).toBe(404);
  });
});

describe('api-reports: POST /v1/pets/{petId}/summary', () => {
  it('[US-059] [FR-177] [FR-180] renders a real PDF as a base64 binary response with the contract headers', async () => {
    const res = await call(valid);
    expect(res.statusCode).toBe(200);
    expect(res.isBase64Encoded).toBe(true);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toBe('attachment; filename="health-summary.pdf"');
    const bytes = Buffer.from(res.body ?? '', 'base64');
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(1_000);
    expect(h.load).toHaveBeenCalledWith(
      expect.any(String),
      PET,
      expect.objectContaining({ language: 'en' }),
      expect.any(Date),
    );
  });

  it('[FR-177] the filename never carries the pet name', async () => {
    const res = await call({ ...valid, language: 'fr' });
    expect(res.headers['content-disposition']).not.toMatch(/rex|max|\.\./i);
  });

  it('[NFR-011] consumes one summary-pdf-sub window per request', async () => {
    await call(valid);
    const keys = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input.Key as { PK: string });
    expect(keys[0]?.PK).toContain('RATE#summary-pdf-sub#');
  });

  it('[NFR-011] 429 with Retry-After over the limit, nothing is loaded or rendered', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 21 } });
    const res = await call(valid);
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect((bodyOf(res) as { code: string }).code).toBe('RATE_LIMITED');
    expect(h.load).not.toHaveBeenCalled();
  });

  it('[NFR-011] fail closed: 503 rate_limit_store_unavailable when the limiter store is down', async () => {
    ddb.on(UpdateCommand).rejects(new Error('boom'));
    const res = await call(valid);
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBeDefined();
    expect(bodyOf(res)).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      details: { reason: 'rate_limit_store_unavailable' },
    });
    expect(h.load).not.toHaveBeenCalled();
  });

  it('[NFR-010] 404 for another user or a deleting pet (ownership)', async () => {
    h.load.mockRejectedValue(new NotFoundError());
    const res = await call(valid);
    expect(res.statusCode).toBe(404);
    expect((bodyOf(res) as { code: string }).code).toBe('NOT_FOUND');
  });

  it('[NFR-009] 400 on an invalid body, path id or unknown field; nothing is loaded', async () => {
    for (const body of [
      { language: 'de', sections: ['visits'] },
      { language: 'en', sections: [] },
      { ...valid, extra: 1 },
    ]) {
      expect((await call(body)).statusCode).toBe(400);
    }
    expect((await call(valid, { path: '/v1/pets/not-an-id/summary' })).statusCode).toBe(400);
    expect(h.load).not.toHaveBeenCalled();
  });

  it('[NFR-009] 415 when the body is not declared as JSON', async () => {
    const res = await call(undefined, {
      raw: JSON.stringify(valid),
      headers: { 'content-type': 'text/plain' },
    });
    expect(res.statusCode).toBe(415);
  });

  it('[NFR-009] 401 when the session was invalidated', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '2999-01-01T00:00:00.000Z',
        consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
      }),
    );
    expect((await call(valid)).statusCode).toBe(401);
  });

  it('[US-059] 409 when the terms acceptance is pending', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '1970-01-01T00:00:00.000Z',
        consents: {},
      }),
    );
    const res = await call(valid);
    expect(res.statusCode).toBe(409);
    expect(h.load).not.toHaveBeenCalled();
  });

  it('[FR-177] 503 summary_too_large above 4 MB, no body', async () => {
    h.render = () => Promise.resolve(new Uint8Array(4 * 1024 * 1024 + 1));
    const res = await call(valid);
    expect(res.statusCode).toBe(503);
    expect(bodyOf(res)).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      details: { reason: 'summary_too_large' },
    });
    expect(res.headers['content-type']).toBe('application/json');
  });

  it('[FR-177] a render over the 12 s budget answers 503 and leaves no timer behind', async () => {
    vi.useFakeTimers();
    h.render = () => new Promise<Uint8Array>(() => undefined);
    const pending = call(valid);
    await vi.advanceTimersByTimeAsync(12_001);
    const res = await pending;
    expect(res.statusCode).toBe(503);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[FR-177] [CL-08] a synchronously blocking render past the budget answers 503', async () => {
    setRenderBudgetMs(20);
    h.render = () => {
      const end = Date.now() + 60;
      while (Date.now() < end) {
        /* busy loop: the timer cannot fire */
      }
      return Promise.resolve(new Uint8Array([1]));
    };
    const res = await call(valid);
    expect(res.statusCode).toBe(503);
    expect(bodyOf(res)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('[FR-177] [CL-08] the real renderer stops between sections once the deadline passed', async () => {
    setRenderBudgetMs(-1);
    const res = await call(valid);
    expect(res.statusCode).toBe(503);
  });
});

describe('api-reports: logs (CL-32, NFR-021)', () => {
  const spies = () => ({
    info: vi.spyOn(logger, 'info'),
    warn: vi.spyOn(logger, 'warn'),
  });

  it('[NFR-021] SummaryGenerated carries ids, sections, language, bytes and ms only', async () => {
    const { info, warn } = spies();
    await call({
      ...valid,
      owner: { name: OWNER_NAME, phone: OWNER_PHONE },
    });
    const generated = info.mock.calls.find((c) => c[0] === 'SummaryGenerated');
    const fields = generated?.[1] as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(['bytes', 'language', 'ms', 'petId', 'sections']);
    expect(fields).toMatchObject({ petId: PET, language: 'en' });
    expect(Array.isArray(fields.sections)).toBe(true);
    expect(typeof fields.bytes).toBe('number');
    const all = JSON.stringify([...info.mock.calls, ...warn.mock.calls]);
    expect(all).not.toContain(OWNER_NAME);
    expect(all).not.toContain(OWNER_PHONE);
    expect(all).not.toContain(fullData().pet.name);
  });

  it('[NFR-021] [FR-179] SummaryUnconfirmedRecordSkipped logs a count, never a record', async () => {
    const data = fullData();
    data.records.push({
      recordId: 'SKIPPED-ID-1',
      category: 'vaccination',
      date: '2026-05-05',
      product: 'ZZSECRETPRODUCT',
      origin: { type: 'ai-import', importId: 'I1' },
    });
    h.load.mockResolvedValue(data);
    const { warn } = spies();
    const res = await call({ language: 'en', sections: ['vaccinations'] });
    expect(res.statusCode).toBe(200);
    const skipped = warn.mock.calls.find((c) => c[0] === 'SummaryUnconfirmedRecordSkipped');
    // The fixture already holds one unconfirmed import record; this adds a second.
    expect(skipped?.[1]).toEqual({ petId: PET, count: 2 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ZZSECRETPRODUCT');
  });

  it('[NFR-021] SummaryFailed carries the error code only', async () => {
    h.load.mockRejectedValue(new NotFoundError());
    const { warn } = spies();
    await call(valid);
    const failed = warn.mock.calls.find((c) => c[0] === 'SummaryFailed');
    expect(failed?.[1]).toEqual({ code: 'NOT_FOUND' });
  });
});
