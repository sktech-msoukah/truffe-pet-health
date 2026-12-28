// Back-office API hooks [US-007] [US-065] [US-066] [FR-190] [FR-191] [FR-192] [FR-193] [FR-194].
import {
  AdminActionResponseSchema,
  type AdminDeletionRequestSchema,
  type MfaResetRequestSchema,
  AdminMeSchema,
  AuditPageSchema,
  SetRolesResponseSchema,
  UserMetadataSchema,
  type AuditPage,
  type AuditQuery,
  type ReasonOnly,
  type SetRoles,
  type UserMetadata,
} from '@truffe-pet-health/shared/api/admin';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { type z } from 'zod';
import { apiRequest } from './client.ts';

export const adminKeys = {
  me: ['admin', 'me'] as const,
  user: (userId: string) => ['admin', 'user', userId] as const,
  audit: (query: object) => ['admin', 'audit', query] as const,
};

type AdminAction = z.infer<typeof AdminActionResponseSchema>;
type MfaResetInput = z.infer<typeof MfaResetRequestSchema>;
type AdminDeletionRequestInput = z.infer<typeof AdminDeletionRequestSchema>;
type SetRolesResult = z.infer<typeof SetRolesResponseSchema>;

export type AdminUserAction =
  | 'disable'
  | 'enable'
  | 'resend-verification'
  | 'quota-reset'
  | 'suppression-clear'
  | 'mfa-reset'
  | 'deletion';

const userPath = (userId: string): string => `/v1/admin/users/${encodeURIComponent(userId)}`;

/** Roles and capabilities of the caller (from the server, not the token). */
export type AdminMe = z.infer<typeof AdminMeSchema>;

export function useAdminMe(enabled = true): UseQueryResult<AdminMe> {
  return useQuery({
    queryKey: adminKeys.me,
    queryFn: () => apiRequest('/v1/admin/me', { schema: AdminMeSchema }),
    enabled,
    retry: false,
  });
}

/** Exact email search; a mutation because nothing is cached or listed (FR-191). */
export function useSearchUser(): UseMutationResult<UserMetadata, Error, { email: string }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/admin/users/search', {
        method: 'POST',
        body,
        schema: UserMetadataSchema,
      }),
    onSuccess: (user) => queryClient.setQueryData(adminKeys.user(user.userId), user),
  });
}

export function useUserMetadata(userId: string | undefined): UseQueryResult<UserMetadata> {
  return useQuery({
    queryKey: adminKeys.user(userId ?? ''),
    queryFn: () => apiRequest(userPath(userId ?? ''), { schema: UserMetadataSchema }),
    enabled: userId !== undefined,
  });
}

/** Support action with a mandatory reason (disable, enable, mfa-reset, deletion, ...). */
export function useAdminUserAction(
  action: AdminUserAction,
): UseMutationResult<
  AdminAction,
  Error,
  { userId: string; body: ReasonOnly | MfaResetInput | AdminDeletionRequestInput }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, body }) =>
      apiRequest(`${userPath(userId)}/${action}`, {
        method: 'POST',
        body,
        schema: AdminActionResponseSchema,
      }),
    onSuccess: (result, { userId }) => {
      if ('userId' in result) queryClient.setQueryData(adminKeys.user(userId), result);
      else void queryClient.invalidateQueries({ queryKey: adminKeys.user(userId) });
    },
  });
}

export function useSetUserRoles(): UseMutationResult<
  SetRolesResult,
  Error,
  { userId: string; body: SetRoles }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, body }) =>
      apiRequest(`${userPath(userId)}/roles`, {
        method: 'PUT',
        body,
        schema: SetRolesResponseSchema,
      }),
    onSuccess: (_result, { userId }) =>
      queryClient.invalidateQueries({ queryKey: adminKeys.user(userId) }),
  });
}

/** Builds the audit query string, dropping empty values. */
export function auditSearch(query: Partial<AuditQuery>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function useAuditLog(query: Partial<AuditQuery>, enabled = true): UseQueryResult<AuditPage> {
  return useQuery({
    queryKey: adminKeys.audit(query),
    queryFn: () => apiRequest(`/v1/admin/audit${auditSearch(query)}`, { schema: AuditPageSchema }),
    enabled,
  });
}
