// Account API hooks of 002 [US-008] [US-009] [US-010] [US-011] [US-013] [US-014]
// [FR-016] [FR-018] [FR-020] [FR-023] [FR-029] [FR-031]. Keys per resource; mutations invalidate.
import {
  AcceptancesResponseSchema,
  DeletionAcceptedSchema,
  EmailChangeAcceptedSchema,
  EmailChangeVerifiedSchema,
  ExportDownloadSchema,
  ExportJobSchema,
  ExportListSchema,
  PreferencesSchema,
  type AcceptancesRequest,
  type DeletionRequest,
  type EmailChangeRequest,
  type EmailChangeVerifyRequest,
  type Preferences,
  type PreferencesUpdate,
} from '@truffe-pet-health/shared/api/account';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { type z } from 'zod';
import { apiRequest } from './client.ts';
import { queryKeys as sessionKeys } from './queries.ts';

export const accountKeys = {
  preferences: ['me', 'preferences'] as const,
  exports: ['me', 'exports'] as const,
  export: (id: string) => ['me', 'exports', id] as const,
};

type ExportList = z.infer<typeof ExportListSchema>;
type ExportJobView = z.infer<typeof ExportJobSchema>;
type Accepted = z.infer<typeof EmailChangeAcceptedSchema>;
type Verified = z.infer<typeof EmailChangeVerifiedSchema>;
type Download = z.infer<typeof ExportDownloadSchema>;
type DeletionAccepted = z.infer<typeof DeletionAcceptedSchema>;
type AcceptancesResult = z.infer<typeof AcceptancesResponseSchema>;

/** `If-Match` value of a preferences version (`"v7"`). */
export function ifMatch(version: number): string {
  return `"v${String(version)}"`;
}

export function usePreferences(): UseQueryResult<Preferences> {
  return useQuery({
    queryKey: accountKeys.preferences,
    queryFn: () => apiRequest('/v1/me/preferences', { schema: PreferencesSchema }),
  });
}

/** Optimistic concurrency: a stale version answers 409/412, shown as a conflict with reload. */
export function useUpdatePreferences(): UseMutationResult<
  Preferences,
  Error,
  { version: number; update: PreferencesUpdate }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, update }) =>
      apiRequest('/v1/me/preferences', {
        method: 'PUT',
        body: update,
        headers: { 'if-match': ifMatch(version) },
        schema: PreferencesSchema,
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(accountKeys.preferences, saved);
      // Language and zone come from the session too.
      void queryClient.invalidateQueries({ queryKey: sessionKeys.session });
    },
  });
}

export function useRequestEmailChange(): UseMutationResult<Accepted, Error, EmailChangeRequest> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/me/email-change', {
        method: 'POST',
        body,
        schema: EmailChangeAcceptedSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accountKeys.preferences }),
  });
}

export function useVerifyEmailChange(): UseMutationResult<
  Verified,
  Error,
  EmailChangeVerifyRequest
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/me/email-change/verify', {
        method: 'POST',
        body,
        schema: EmailChangeVerifiedSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accountKeys.preferences });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.session });
    },
  });
}

/** Polls every 5 s while an export is pending. */
export function useExports(): UseQueryResult<ExportList> {
  return useQuery({
    queryKey: accountKeys.exports,
    queryFn: () => apiRequest('/v1/me/exports', { schema: ExportListSchema }),
    refetchInterval: (query) =>
      query.state.data?.items.some((job) => job.status === 'pending') ? 5000 : false,
  });
}

export function useRequestExport(): UseMutationResult<ExportJobView, Error, void> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest('/v1/me/exports', { method: 'POST', schema: ExportJobSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accountKeys.exports }),
  });
}

/** Short-lived signed URL, fetched on click and never cached. */
export function useExportDownload(): UseMutationResult<Download, Error, string> {
  return useMutation({
    mutationFn: (exportId) =>
      apiRequest(`/v1/me/exports/${encodeURIComponent(exportId)}/download`, {
        schema: ExportDownloadSchema,
      }),
  });
}

export function useRequestDeletion(): UseMutationResult<DeletionAccepted, Error, DeletionRequest> {
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/me/deletion', {
        method: 'POST',
        body,
        schema: DeletionAcceptedSchema,
      }),
  });
}

export function useRecordAcceptances(): UseMutationResult<
  AcceptancesResult,
  Error,
  AcceptancesRequest
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/me/acceptances', {
        method: 'POST',
        body,
        schema: AcceptancesResponseSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: sessionKeys.session }),
  });
}
