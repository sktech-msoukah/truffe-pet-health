import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import {
  feedbackConflict,
  feedbackListSearch,
  feedbackPageRefusal,
  fetchFeedback,
  fetchFeedbackList,
  fetchFeedbackPageUrl,
  resolveFeedback,
} from './api-feedback.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const FB = '01JFFFFFFFFFFFFFFFFFFFFFFF';
const callOf = (i = 0) =>
  client.apiRequest.mock.calls[i] as [
    string,
    { method?: string; headers?: Record<string, string> },
  ];

beforeEach(() => client.apiRequest.mockReset());

describe('admin feedback api', () => {
  it('[FR-212] list builds the query with status, category, limit and cursor', async () => {
    client.apiRequest.mockResolvedValue({ items: [] });
    expect(feedbackListSearch({ status: 'open' })).toBe('?status=open');
    await fetchFeedbackList({ status: 'resolved', category: 'bug', limit: 20 }, 'abc');
    expect(callOf()[0]).toBe('/v1/admin/feedback?status=resolved&category=bug&limit=20&cursor=abc');
  });

  it('[FR-212] detail and page URL use the item path', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchFeedback(USER, FB);
    await fetchFeedbackPageUrl(USER, FB);
    expect(callOf(0)[0]).toBe(`/v1/admin/feedback/${USER}/${FB}`);
    expect(callOf(1)[0]).toBe(`/v1/admin/feedback/${USER}/${FB}/page`);
  });

  it('[FR-212] resolve posts with If-Match "v<version>"', async () => {
    client.apiRequest.mockResolvedValue({});
    await resolveFeedback(USER, FB, 2);
    expect(callOf()[0]).toBe(`/v1/admin/feedback/${USER}/${FB}/resolve`);
    expect(callOf()[1].method).toBe('POST');
    expect(callOf()[1].headers?.['if-match']).toBe('"v2"');
  });

  it('[FR-212] reads the page refusal reason and the conflict current item', () => {
    const notFound = (details?: Record<string, unknown>) =>
      new ApiClientError({
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'notFound',
        ...(details ? { details } : {}),
      });
    expect(feedbackPageRefusal(notFound({ reason: 'page_permission_ended' }))).toBe(
      'page_permission_ended',
    );
    expect(feedbackPageRefusal(notFound())).toBeUndefined();
    expect(feedbackPageRefusal(new Error('x'))).toBeUndefined();
    const current = {
      userId: USER,
      feedbackId: FB,
      category: 'bug',
      status: 'resolved',
      createdAt: '2026-12-20T10:00:00Z',
      text: 'x',
      pagePermission: { state: 'ended' },
      version: 3,
    };
    const conflict = new ApiClientError({
      status: 409,
      code: 'VERSION_CONFLICT',
      messageKey: 'versionConflict',
      details: { current },
    });
    expect(feedbackConflict(conflict)?.version).toBe(3);
    expect(feedbackConflict(notFound())).toBeUndefined();
  });
});
