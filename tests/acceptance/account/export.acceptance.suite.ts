import { ExportArchiveSchema } from '@truffe-pet-health/shared/account/export-archive';
import {
  ExportDownloadSchema,
  ExportJobSchema,
  ExportListSchema,
} from '@truffe-pet-health/shared/api/account';
import { SessionResponseSchema } from '@truffe-pet-health/shared/api/me';
import { describe, expect, it } from 'vitest';

import { api, pollUntil, unzip, waitForAudit, type IdentityRuntime } from './helpers.ts';

/**
 * [US-010] [FR-020] [FR-021] [FR-022] [NFR-001] [NFR-019] Export flow on dev (T053).
 * Registered by account.acceptance.test.ts on ITS user (an export is limited to 1 per 24 h per user), so the
 * run stays within 3 users and 4 Cognito emails. It lives in a `.suite.ts` file (not a test file) on purpose:
 * a separate test file would need its own user, one more Cognito sign-up email.
 */
export interface ExportCtx {
  readonly rt: () => IdentityRuntime;
  readonly sub: () => string;
  readonly token: () => string;
}

const EXPORT_POLL_MS = 5 * 60_000;

export function registerExportSuite(ctx: ExportCtx): void {
  describe(
    '[US-010] export (FR-020, FR-021, FR-022)',
    { timeout: EXPORT_POLL_MS + 120_000 },
    () => {
      let exportId = '';
      let firstRequestedAt = 0;

      it('[FR-021] request answers 202 with a pending job', async () => {
        const res = await api(ctx.rt(), 'POST', '/v1/me/exports', { token: ctx.token() });
        expect(res.status).toBe(202);
        const job = ExportJobSchema.parse(res.body);
        expect(job.status).toBe('pending');
        exportId = job.exportId;
        firstRequestedAt = Date.now();
      });

      it('[FR-022] a second request within 24 h is 429 with details.retryAt in the future', async () => {
        const res = await api<{ code?: string; details?: { retryAt?: string } }>(
          ctx.rt(),
          'POST',
          '/v1/me/exports',
          { token: ctx.token() },
        );
        expect(res.status).toBe(429);
        expect(res.body.code).toBe('RATE_LIMITED');
        expect(Date.parse(res.body.details?.retryAt ?? '')).toBeGreaterThan(firstRequestedAt);
        expect(res.headers.get('retry-after')).toMatch(/^[0-9]+$/);
      });

      it('[FR-021] the job becomes ready within 5 minutes and appears in the list', async () => {
        const job = await pollUntil(
          'export ready',
          async () => {
            const res = await api(ctx.rt(), 'GET', `/v1/me/exports/${exportId}`, {
              token: ctx.token(),
            });
            expect(res.status).toBe(200);
            const parsed = ExportJobSchema.parse(res.body);
            if (parsed.status === 'failed' || parsed.status === 'cancelled') {
              throw new Error(`Export ended as ${parsed.status}`);
            }
            return parsed.status === 'ready' ? parsed : undefined;
          },
          EXPORT_POLL_MS,
        );
        expect(job.availableUntil).toBeDefined();
        const list = ExportListSchema.parse(
          (await api(ctx.rt(), 'GET', '/v1/me/exports', { token: ctx.token() })).body,
        );
        expect(list.items.map((i) => i.exportId)).toContain(exportId);
        const session = SessionResponseSchema.parse(
          (await api(ctx.rt(), 'GET', '/v1/me/session', { token: ctx.token() })).body,
        );
        expect(session.exportReady?.exportId).toBe(exportId);
      });

      it('[FR-020] [NFR-019] download -> unzip -> data.json satisfies ExportArchiveSchema, no internal key', async () => {
        const dl = await api(ctx.rt(), 'GET', `/v1/me/exports/${exportId}/download`, {
          token: ctx.token(),
        });
        expect(dl.status).toBe(200);
        expect(dl.headers.get('cache-control')).toContain('no-store');
        const { url } = ExportDownloadSchema.parse(dl.body);
        const zip = Buffer.from(
          await (await fetch(url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer(),
        );
        const entries = unzip(zip);
        const data = entries.get('data.json');
        expect(data, `entries: ${[...entries.keys()].join(', ')}`).toBeDefined();
        const archive = ExportArchiveSchema.parse(
          JSON.parse((data ?? Buffer.alloc(0)).toString('utf8')),
        );
        expect(archive.account.userId).toBe(ctx.sub());
        expect(archive.consents.map((c) => c.docType)).toEqual(
          expect.arrayContaining(['terms', 'privacy']),
        );
        expect(await waitForAudit(ctx.rt(), ctx.sub(), 'account.export.downloaded')).toBe(true);
      });

      it('[FR-021] an unknown export id is a 404', async () => {
        const res = await api(ctx.rt(), 'GET', '/v1/me/exports/00000000000000000000000000', {
          token: ctx.token(),
        });
        expect(res.status).toBe(404);
      });
    },
  );
}
