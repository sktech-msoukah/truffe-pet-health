import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { draftView } from './rules-fixtures.ts';
import {
  createRulesDraft,
  discardRulesDraft,
  fetchRulesOverview,
  fetchRulesVersion,
  markRulesVerified,
  publishRulesDraft,
  rulesDraftConflict,
  rulesAdminKeys,
  rulesErrorReason,
  runReferenceCases,
  updateRulesDraft,
  useSaveRulesDraft,
  type DraftUpdate,
} from './api-rules.ts';

type Call = [
  string,
  { method?: string; headers?: Record<string, string>; body?: unknown; anonymous?: boolean },
];
const lastCall = (): Call => client.apiRequest.mock.calls.at(-1) as Call;

const conflict = (details?: Record<string, unknown>) =>
  new ApiClientError({
    status: 409,
    code: 'VERSION_CONFLICT',
    messageKey: 'versionConflict',
    ...(details ? { details } : {}),
  });

beforeEach(() => {
  client.apiRequest.mockReset();
});

describe('admin rules api', () => {
  it('[FR-202] gets the overview and a version', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchRulesOverview();
    expect(lastCall()[0]).toBe('/v1/admin/rules');
    await fetchRulesVersion('2026.1');
    expect(lastCall()[0]).toBe('/v1/admin/rules/versions/2026.1');
  });

  it('[FR-200] creates a draft with POST', async () => {
    client.apiRequest.mockResolvedValue({});
    await createRulesDraft({ basedOn: '2026.1' });
    expect(lastCall()[0]).toBe('/v1/admin/rules/drafts');
    expect(lastCall()[1].method).toBe('POST');
    expect(lastCall()[1].body).toEqual({ basedOn: '2026.1' });
  });

  it('[FR-200] saves a draft with PUT and If-Match "v<rowVersion>"', async () => {
    client.apiRequest.mockResolvedValue({});
    const body = { content: {} } as unknown as DraftUpdate;
    await updateRulesDraft('2026.2', 3, body);
    expect(lastCall()[0]).toBe('/v1/admin/rules/drafts/2026.2');
    expect(lastCall()[1].method).toBe('PUT');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v3"');
  });

  it('[FR-200] discards with DELETE and If-Match', async () => {
    client.apiRequest.mockResolvedValue(undefined);
    await discardRulesDraft('2026.2', 5);
    expect(lastCall()[1].method).toBe('DELETE');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v5"');
  });

  it('[FR-201] runs and publishes', async () => {
    client.apiRequest.mockResolvedValue({});
    await runReferenceCases('2026.2');
    expect(lastCall()[0]).toBe('/v1/admin/rules/drafts/2026.2/runs');
    expect(lastCall()[1].method).toBe('POST');
    await publishRulesDraft('2026.2', 4, { runId: '01J00000000000000000000001' });
    expect(lastCall()[0]).toBe('/v1/admin/rules/drafts/2026.2/publish');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v4"');
    expect(lastCall()[1].body).toEqual({ runId: '01J00000000000000000000001' });
  });

  it('[FR-203] verification carries the Idempotency-Key', async () => {
    client.apiRequest.mockResolvedValue({});
    await markRulesVerified('2026.1', { ruleCodes: ['RULE-RAB-1'], source: 'EUR-Lex' }, 'key-1');
    expect(lastCall()[0]).toBe('/v1/admin/rules/versions/2026.1/verifications');
    expect(lastCall()[1].method).toBe('POST');
    expect(lastCall()[1].headers?.['idempotency-key']).toBe('key-1');
  });

  it('[FR-200] conflict: only a 409 VERSION_CONFLICT with a valid current view is returned', () => {
    expect(rulesDraftConflict(conflict({ current: { nope: true } }))).toBeUndefined();
    expect(rulesDraftConflict(conflict())).toBeUndefined();
    expect(rulesDraftConflict(new Error('x'))).toBeUndefined();
  });

  it('[FR-201] reads details.reason of a refusal', () => {
    const error = new ApiClientError({
      status: 409,
      code: 'RESOURCE_READ_ONLY',
      messageKey: 'resourceReadOnly',
      details: { reason: 'run_required' },
    });
    expect(rulesErrorReason(error)).toBe('run_required');
    expect(rulesErrorReason(new Error('x'))).toBeUndefined();
  });
});

describe('useSaveRulesDraft', () => {
  const body = { content: {} } as unknown as DraftUpdate;
  const setup = (cached: unknown) => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(rulesAdminKeys.version('2026.2'), cached);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    return { qc, ...renderHook(() => useSaveRulesDraft(), { wrapper }) };
  };

  it('[FR-200] [US-068] a 409 VERSION_CONFLICT replaces the cached version with the server current view', async () => {
    const current = draftView({ rowVersion: 5 });
    client.apiRequest.mockRejectedValue(conflict({ current }));
    const { qc, result } = setup(draftView({ rowVersion: 2 }));
    result.current.mutate({ version: '2026.2', rowVersion: 2, body });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData(rulesAdminKeys.version('2026.2'))).toEqual(current);
    expect(lastCall()[1].headers?.['if-match']).toBe('"v2"');
  });

  it('[FR-200] a conflict without a current view leaves the cached version untouched', async () => {
    client.apiRequest.mockRejectedValue(conflict());
    const cached = draftView({ rowVersion: 2 });
    const { qc, result } = setup(cached);
    result.current.mutate({ version: '2026.2', rowVersion: 2, body });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData(rulesAdminKeys.version('2026.2'))).toEqual(cached);
  });
});
