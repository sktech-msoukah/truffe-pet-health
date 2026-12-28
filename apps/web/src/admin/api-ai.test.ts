import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { aiConfigConflict, fetchAiConfig, putAiConfig, type AiConfigUpdate } from './api-ai.ts';

const update: AiConfigUpdate = {
  activeModelId: 'eu.amazon.nova-2-lite-v1:0',
  modelSettings: {},
  monthlyImportQuota: 30,
  spendCapUsd: 15,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  reason: 'Better results',
};

beforeEach(() => client.apiRequest.mockReset());

describe('admin ai-config api', () => {
  it('[FR-196] gets /v1/admin/ai-config', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchAiConfig();
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe('/v1/admin/ai-config');
  });

  it('[FR-196] puts with If-Match "v<version>"', async () => {
    client.apiRequest.mockResolvedValue({});
    await putAiConfig(4, update);
    const [path, options] = client.apiRequest.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: unknown },
    ];
    expect(path).toBe('/v1/admin/ai-config');
    expect(options.method).toBe('PUT');
    expect(options.headers['if-match']).toBe('"v4"');
    expect(options.body).toEqual(update);
  });

  it('[FR-197] conflict: only a 409 VERSION_CONFLICT with a valid current view is returned', () => {
    const conflict = (details?: Record<string, unknown>) =>
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'versionConflict',
        ...(details ? { details } : {}),
      });
    expect(aiConfigConflict(conflict({ current: { nope: true } }))).toBeUndefined();
    expect(aiConfigConflict(conflict())).toBeUndefined();
    expect(aiConfigConflict(new Error('x'))).toBeUndefined();
    expect(
      aiConfigConflict(
        new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
      ),
    ).toBeUndefined();
  });
});
