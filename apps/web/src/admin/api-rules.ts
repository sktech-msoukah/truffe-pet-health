// Back office rules catalogue data layer of 009 (D15) [US-068] [US-069] [FR-200] [FR-201] [FR-202] [FR-203]:
// overview, version view, draft create / save / discard, reference run, publish and "mark verified". Drafts carry
// `If-Match` (the view's `rowVersion`); a 409 `VERSION_CONFLICT` holds the current view in `details.current`.
// Verification carries an `Idempotency-Key` (one per submission).
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  RulesOverviewSchema,
  RulesVersionViewSchema,
  RunResultSchema,
  type DraftCreate,
  type DraftUpdate,
  type PublishRequest,
  type RulesOverview,
  type RulesVersionView,
  type RunResult,
  type VerificationRequest,
} from '@truffe-pet-health/shared/api/rules';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiClientError, apiRequest } from '../api/client.ts';
import { publicRulesKeys, rabiesKeys } from '../rules/api.ts';

export type {
  DraftCreate,
  DraftUpdate,
  PublishRequest,
  RulesOverview,
  RulesVersionView,
  RunResult,
  VerificationRequest,
};

export const rulesAdminKeys = {
  all: ['admin', 'rules'] as const,
  overview: ['admin', 'rules', 'overview'] as const,
  version: (version: string) => ['admin', 'rules', 'version', version] as const,
};

const versionPath = (version: string): string =>
  `/v1/admin/rules/versions/${encodeURIComponent(version)}`;
const draftPath = (version: string): string =>
  `/v1/admin/rules/drafts/${encodeURIComponent(version)}`;

export function fetchRulesOverview(signal?: AbortSignal): Promise<RulesOverview> {
  return apiRequest('/v1/admin/rules', {
    schema: RulesOverviewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchRulesVersion(
  version: string,
  signal?: AbortSignal,
): Promise<RulesVersionView> {
  return apiRequest(versionPath(version), {
    schema: RulesVersionViewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function createRulesDraft(body: DraftCreate = {}): Promise<RulesVersionView> {
  return apiRequest('/v1/admin/rules/drafts', {
    method: 'POST',
    body,
    schema: RulesVersionViewSchema,
  });
}

export function updateRulesDraft(
  version: string,
  rowVersion: number,
  body: DraftUpdate,
): Promise<RulesVersionView> {
  return apiRequest(draftPath(version), {
    method: 'PUT',
    body,
    headers: { 'if-match': etagOf(rowVersion) },
    schema: RulesVersionViewSchema,
  });
}

export function discardRulesDraft(version: string, rowVersion: number): Promise<void> {
  return apiRequest<void>(draftPath(version), {
    method: 'DELETE',
    headers: { 'if-match': etagOf(rowVersion) },
  });
}

export function runReferenceCases(version: string): Promise<RunResult> {
  return apiRequest(`${draftPath(version)}/runs`, {
    method: 'POST',
    schema: RunResultSchema,
  });
}

export function publishRulesDraft(
  version: string,
  rowVersion: number,
  body: PublishRequest,
): Promise<RulesVersionView> {
  return apiRequest(`${draftPath(version)}/publish`, {
    method: 'POST',
    body,
    headers: { 'if-match': etagOf(rowVersion) },
    schema: RulesVersionViewSchema,
  });
}

export function markRulesVerified(
  version: string,
  body: VerificationRequest,
  idempotencyKey: string,
): Promise<RulesVersionView> {
  return apiRequest(`${versionPath(version)}/verifications`, {
    method: 'POST',
    body,
    headers: { 'idempotency-key': idempotencyKey },
    schema: RulesVersionViewSchema,
  });
}

/** The current draft carried by a 409 `VERSION_CONFLICT`, or `undefined` for any other error. */
export function rulesDraftConflict(error: unknown): RulesVersionView | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409) return undefined;
  if (error.code !== 'VERSION_CONFLICT') return undefined;
  const parsed = RulesVersionViewSchema.safeParse(error.details?.current);
  return parsed.success ? parsed.data : undefined;
}

/** `details.reason` of a refusal (`draft_exists`, `run_required`, `version_published`...), or `undefined`. */
export function rulesErrorReason(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError)) return undefined;
  const reason = error.details?.reason;
  return typeof reason === 'string' ? reason : undefined;
}

export function useRulesOverview(enabled = true): UseQueryResult<RulesOverview> {
  return useQuery({
    queryKey: rulesAdminKeys.overview,
    queryFn: ({ signal }) => fetchRulesOverview(signal),
    enabled,
  });
}

export function useRulesVersion(version: string | undefined): UseQueryResult<RulesVersionView> {
  return useQuery({
    queryKey: rulesAdminKeys.version(version ?? ''),
    queryFn: ({ signal }) => fetchRulesVersion(version ?? '', signal),
    enabled: version !== undefined,
    retry: false,
  });
}

function refreshOverview(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: rulesAdminKeys.overview });
}

export function useCreateRulesDraft(): UseMutationResult<
  RulesVersionView,
  Error,
  DraftCreate | void
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) => createRulesDraft(body ?? {}),
    onSuccess: (view) => {
      queryClient.setQueryData(rulesAdminKeys.version(view.version), view);
      refreshOverview(queryClient);
    },
  });
}

/** Saves with the `rowVersion` the editor was loaded from; the answer (or a 409's current view) replaces the cache. */
export function useSaveRulesDraft(): UseMutationResult<
  RulesVersionView,
  Error,
  { version: string; rowVersion: number; body: DraftUpdate }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, rowVersion, body }) => updateRulesDraft(version, rowVersion, body),
    onSuccess: (view) => {
      queryClient.setQueryData(rulesAdminKeys.version(view.version), view);
      refreshOverview(queryClient);
    },
    onError: (error, { version }) => {
      const current = rulesDraftConflict(error);
      if (current) queryClient.setQueryData(rulesAdminKeys.version(version), current);
    },
  });
}

export function useDiscardRulesDraft(): UseMutationResult<
  void,
  Error,
  { version: string; rowVersion: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, rowVersion }) => discardRulesDraft(version, rowVersion),
    onSuccess: (_void, { version }) => {
      queryClient.removeQueries({ queryKey: rulesAdminKeys.version(version) });
      refreshOverview(queryClient);
    },
    onError: (error, { version }) => {
      const current = rulesDraftConflict(error);
      if (current) queryClient.setQueryData(rulesAdminKeys.version(version), current);
    },
  });
}

/** A run changes the draft's `latestRun`: the version view and the overview are refetched. */
export function useRunRules(): UseMutationResult<RunResult, Error, { version: string }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version }) => runReferenceCases(version),
    onSuccess: (_result, { version }) => {
      void queryClient.invalidateQueries({ queryKey: rulesAdminKeys.version(version) });
      refreshOverview(queryClient);
    },
    // The engine of this deployment may have moved on: the overview carries its version.
    onError: (error) => {
      if (rulesErrorReason(error) === 'engine_incompatible') refreshOverview(queryClient);
    },
  });
}

/** Publishing changes what owners and visitors see: statuses and the public page are refetched. */
export function usePublishRulesDraft(): UseMutationResult<
  RulesVersionView,
  Error,
  { version: string; rowVersion: number; body: PublishRequest }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, rowVersion, body }) => publishRulesDraft(version, rowVersion, body),
    onSuccess: (view) => {
      queryClient.setQueryData(rulesAdminKeys.version(view.version), view);
      refreshOverview(queryClient);
      void queryClient.invalidateQueries({ queryKey: rabiesKeys.all });
      void queryClient.invalidateQueries({ queryKey: publicRulesKeys.all });
    },
    onError: (error, { version }) => {
      const current = rulesDraftConflict(error);
      if (current) queryClient.setQueryData(rulesAdminKeys.version(version), current);
    },
  });
}

export function useVerifyRules(): UseMutationResult<
  RulesVersionView,
  Error,
  { version: string; body: VerificationRequest; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body, idempotencyKey }) =>
      markRulesVerified(version, body, idempotencyKey),
    onSuccess: (view) => {
      queryClient.setQueryData(rulesAdminKeys.version(view.version), view);
      refreshOverview(queryClient);
      void queryClient.invalidateQueries({ queryKey: rabiesKeys.all });
    },
  });
}
