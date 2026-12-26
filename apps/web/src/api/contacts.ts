// Vet contacts data layer of 006 [US-058] [FR-174] [FR-175] [FR-176]: TanStack Query hooks for every contact route.
// Creates carry one `Idempotency-Key` per submission, edits and deletes carry `If-Match` (contact `version`).
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  ContactListSchema,
  ContactViewSchema,
  PrimaryVetResponseSchema,
  type ContactCreateSchema,
  type ContactList,
  type ContactPatchSchema,
  type ContactView,
  type PrimaryVetResponse,
} from '@truffe-pet-health/shared/api/contacts';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { type z } from 'zod';
import { apiRequest } from './client.ts';
import { petKeys } from './pets.ts';
import { recordErrorState, recordKeys } from './records.ts';

export { newIdempotencyKey, useIdempotencyKey } from './reminders.ts';
export { recordErrorState as contactErrorState } from './records.ts';

export type ContactCreateBody = z.input<typeof ContactCreateSchema>;
export type ContactPatchBody = z.input<typeof ContactPatchSchema>;
export type { ContactList, ContactView, PrimaryVetResponse };

export const contactKeys = {
  all: ['contacts'] as const,
  list: ['contacts', 'list'] as const,
  detail: (contactId: string) => ['contacts', 'detail', contactId] as const,
};

const contactPath = (contactId: string): string => `/v1/contacts/${encodeURIComponent(contactId)}`;

/** A contact change can alter the primary vet of pets and the vet card of records. */
function invalidateAfterWrite(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: contactKeys.list });
  void queryClient.invalidateQueries({ queryKey: petKeys.all });
  void queryClient.invalidateQueries({ queryKey: recordKeys.all });
}

/** All contacts (≤ 100, no pagination). */
export function useContacts(options: { enabled?: boolean } = {}): UseQueryResult<ContactList> {
  return useQuery({
    queryKey: contactKeys.list,
    enabled: options.enabled ?? true,
    queryFn: ({ signal }) => apiRequest('/v1/contacts', { schema: ContactListSchema, signal }),
  });
}

export function useContact(contactId: string | undefined): UseQueryResult<ContactView> {
  return useQuery({
    queryKey: contactKeys.detail(contactId ?? ''),
    enabled: contactId !== undefined,
    queryFn: ({ signal }) =>
      apiRequest(contactPath(contactId ?? ''), { schema: ContactViewSchema, signal }),
  });
}

export function useCreateContact(): UseMutationResult<
  ContactView,
  Error,
  { body: ContactCreateBody; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      apiRequest('/v1/contacts', {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: ContactViewSchema,
      }),
    onSuccess: (contact) => {
      queryClient.setQueryData(contactKeys.detail(contact.contactId), contact);
      invalidateAfterWrite(queryClient);
    },
  });
}

export function useUpdateContact(): UseMutationResult<
  ContactView,
  Error,
  { contactId: string; version: number; patch: ContactPatchBody }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ contactId, version, patch }) =>
      apiRequest(contactPath(contactId), {
        method: 'PATCH',
        body: patch,
        headers: { 'if-match': etagOf(version) },
        schema: ContactViewSchema,
      }),
    onSuccess: (contact) => {
      queryClient.setQueryData(contactKeys.detail(contact.contactId), contact);
      invalidateAfterWrite(queryClient);
    },
    onError: (error, vars) => {
      if (recordErrorState(error).kind === 'version_conflict') {
        void queryClient.invalidateQueries({ queryKey: contactKeys.detail(vars.contactId) });
        void queryClient.invalidateQueries({ queryKey: contactKeys.list });
      }
    },
  });
}

export function useDeleteContact(): UseMutationResult<
  void,
  Error,
  { contactId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ contactId, version }) =>
      apiRequest<void>(contactPath(contactId), {
        method: 'DELETE',
        headers: { 'if-match': etagOf(version) },
      }),
    onSuccess: (_void, vars) => {
      queryClient.removeQueries({ queryKey: contactKeys.detail(vars.contactId) });
      invalidateAfterWrite(queryClient);
    },
  });
}

/** Sets (`contactId`) or clears (`null`) the primary vet of a pet. Idempotent, last write wins. */
export function useSetPrimaryVet(): UseMutationResult<
  PrimaryVetResponse,
  Error,
  { petId: string; contactId: string | null }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, contactId }) =>
      apiRequest(`/v1/pets/${encodeURIComponent(petId)}/primary-vet`, {
        method: 'PUT',
        body: { contactId },
        schema: PrimaryVetResponseSchema,
      }),
    onSuccess: () => {
      invalidateAfterWrite(queryClient);
    },
  });
}
