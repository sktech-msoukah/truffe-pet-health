import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import {
  allowanceBlock,
  allowanceFromLimitError,
  allowanceKeys,
  applyAllowanceError,
  useImportAllowance,
  type ImportAllowance,
} from './allowance.ts';

const allowance = (extra: Partial<ImportAllowance> = {}): ImportAllowance => ({
  monthlyQuota: 20,
  used: 18,
  remaining: 2,
  resetsOn: '2027-01-01',
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 8, maxPages: 25 },
  ...extra,
});
const limitError = (details: Record<string, unknown>) =>
  new ApiClientError({
    status: 409,
    code: 'LIMIT_REACHED',
    messageKey: 'limitReached',
    details,
  });

beforeEach(() => client.apiRequest.mockReset());

describe('import allowance', () => {
  it('[FR-148] reads GET /v1/me/import-allowance with staleTime 0 and refetch on focus', async () => {
    client.apiRequest.mockResolvedValue(allowance());
    const queryClient = new QueryClient();
    const wrap = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useImportAllowance(), { wrapper: wrap });
    await waitFor(() => expect(result.current.data?.remaining).toBe(2));
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe('/v1/me/import-allowance');
    const observer = queryClient.getQueryCache().find({ queryKey: allowanceKeys.all });
    const options = observer?.observers[0]?.options;
    expect(options?.staleTime).toBe(0);
    expect(options?.refetchOnWindowFocus).toBe(true);
  });

  it('[FR-148] [FR-149] block is null, monthly_imports or ai_spend_cap (paused wins)', () => {
    expect(allowanceBlock(undefined)).toBeNull();
    expect(allowanceBlock(allowance())).toBeNull();
    expect(allowanceBlock(allowance({ remaining: 0 }))).toBe('monthly_imports');
    expect(
      allowanceBlock(allowance({ remaining: 0, aiPaused: true, pause: { reason: 'spend_cap' } })),
    ).toBe('ai_spend_cap');
  });

  it('[FR-148] maps a 409 monthly_imports to remaining 0 with the reset date', () => {
    const mapped = allowanceFromLimitError(
      limitError({ limit: 'monthly_imports', max: 20, used: 20, resetsOn: '2027-01-01' }),
      allowance(),
    );
    expect(mapped).toMatchObject({
      monthlyQuota: 20,
      used: 20,
      remaining: 0,
      resetsOn: '2027-01-01',
      aiPaused: false,
      pause: null,
      limits: { maxFiles: 8, maxPages: 25 },
    });
  });

  it('[FR-149] maps a 409 ai_spend_cap, with and without a resume date', () => {
    const withDate = allowanceFromLimitError(
      limitError({ limit: 'ai_spend_cap', resumesOn: '2027-01-01' }),
      allowance(),
    );
    expect(withDate).toMatchObject({
      aiPaused: true,
      pause: { reason: 'spend_cap', resumesOn: '2027-01-01' },
      remaining: 2,
    });
    const without = allowanceFromLimitError(limitError({ limit: 'ai_spend_cap' }));
    expect(without?.aiPaused).toBe(true);
    expect(without?.pause).toEqual({ reason: 'spend_cap' });
    expect(without?.limits).toEqual({ maxFiles: 10, maxPages: 30 });
  });

  it('[FR-148] falls back to the first of next month when no date is known', () => {
    const mapped = allowanceFromLimitError(
      limitError({ limit: 'monthly_imports' }),
      undefined,
      new Date('2026-12-28T10:00:00Z'),
    );
    expect(mapped?.resetsOn).toBe('2027-01-01');
  });

  it('ignores other errors and other limits', () => {
    expect(allowanceFromLimitError(new Error('x'))).toBeUndefined();
    expect(allowanceFromLimitError(limitError({ limit: 'import_files', max: 10 }))).toBeUndefined();
    expect(
      allowanceFromLimitError(
        new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
      ),
    ).toBeUndefined();
  });

  it('[FR-148] applyAllowanceError writes the mapped allowance into the cache', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(allowanceKeys.all, allowance());
    expect(
      applyAllowanceError(
        queryClient,
        limitError({ limit: 'monthly_imports', max: 20, used: 20, resetsOn: '2027-01-01' }),
      ),
    ).toBe(true);
    expect(queryClient.getQueryData<ImportAllowance>(allowanceKeys.all)?.remaining).toBe(0);
    expect(applyAllowanceError(queryClient, new Error('x'))).toBe(false);
  });
});
