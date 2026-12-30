// Pet data layer of 003 [US-020] [US-022] [US-023] [FR-039] [FR-056] [NFR-002]: TanStack Query hooks for
// every route of the contract, `If-Match` from the cached resource version, one `Idempotency-Key` per form
// submission (reused on retry), UI-state mapping of the 409 codes, and the bounded photo upload.
import {
  IdentificationCheckResponseSchema,
  IdentificationSavedSchema,
  PassportViewSchema,
  PetDetailSchema,
  PetPageSchema,
  PetPhotoSchema,
  PetDeletionAcceptedSchema,
  PhotoUploadSlotSchema,
  PhotoUploadStatusSchema,
  WeightEntrySchema,
  WeightListSchema,
  etagOf,
  isPhotoSizeAllowed,
  type IdentificationCheckRequestSchema,
  type IdentificationInput,
  type PassportInput,
  type PetCreate,
  type PetDetail,
  type PetPhoto,
  type PetUpdate,
  type PetVisibleStatus,
  type WeightInput,
} from '@truffe-pet-health/shared/api/pets';
import { PHOTO_CONTENT_TYPES, PHOTO_TIMING, type Crop } from '@truffe-pet-health/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { type z } from 'zod';
import { rabiesKeys } from '../rules/api.ts';
import { dashboardKeys } from './dashboard.ts';
import { ApiClientError, apiRequest } from './client.ts';

type PetPage = z.infer<typeof PetPageSchema>;
type IdentificationSaved = z.infer<typeof IdentificationSavedSchema>;
type IdentificationCheck = z.infer<typeof IdentificationCheckResponseSchema>;
type IdentificationCheckRequest = z.infer<typeof IdentificationCheckRequestSchema>;
type PassportView = z.infer<typeof PassportViewSchema>;
type WeightList = z.infer<typeof WeightListSchema>;
type WeightEntry = z.infer<typeof WeightEntrySchema>;
type PetDeletionAccepted = z.infer<typeof PetDeletionAcceptedSchema>;

export type PetListView = 'active' | 'archived';

export const petKeys = {
  all: ['pets'] as const,
  list: (view: PetListView) => ['pets', 'list', view] as const,
  detail: (petId: string) => ['pets', 'detail', petId] as const,
  weights: (petId: string) => ['pets', 'weights', petId] as const,
  weightRange: (petId: string, from?: string, to?: string) =>
    ['pets', 'weights', petId, from ?? null, to ?? null] as const,
};

const base = (petId: string): string => `/v1/pets/${encodeURIComponent(petId)}`;

// ---------------------------------------------------------------------------
// Idempotency key: one per form submission, reused by every retry of it (CL-02)
// ---------------------------------------------------------------------------

/** `Idempotency-Key` value matching the contract `^[A-Za-z0-9_-]{8,64}$`. */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Holds the key of the submission in progress. `current()` returns the same key until `renew()`
 * (call it after a success, or when the user edits the form into a different request).
 */
export function useIdempotencyKey(): { current: () => string; renew: () => void } {
  const ref = useRef<string | null>(null);
  const current = useCallback((): string => {
    ref.current ??= newIdempotencyKey();
    return ref.current;
  }, []);
  const renew = useCallback((): void => {
    ref.current = null;
  }, []);
  return { current, renew };
}

// ---------------------------------------------------------------------------
// Error to UI state mapping
// ---------------------------------------------------------------------------

export type PetErrorState =
  | { kind: 'version_conflict'; current?: unknown }
  | { kind: 'read_only' }
  | { kind: 'limit_reached'; max?: number }
  | { kind: 'too_large'; maxBytes?: number }
  | { kind: 'not_found' }
  | { kind: 'rate_limited' }
  | { kind: 'other'; messageKey: string };

/** Maps an API failure to the UI state the pages render ("changed elsewhere, reload", read-only, limit). */
export function petErrorState(error: unknown): PetErrorState {
  if (!(error instanceof ApiClientError)) return { kind: 'other', messageKey: 'unknown' };
  switch (error.code) {
    case 'VERSION_CONFLICT':
      return error.details?.current === undefined
        ? { kind: 'version_conflict' }
        : { kind: 'version_conflict', current: error.details.current };
    case 'RESOURCE_READ_ONLY':
      return { kind: 'read_only' };
    case 'LIMIT_REACHED': {
      const max = error.details?.max;
      return typeof max === 'number' ? { kind: 'limit_reached', max } : { kind: 'limit_reached' };
    }
    case 'PAYLOAD_TOO_LARGE': {
      const maxBytes = error.details?.maxBytes;
      return typeof maxBytes === 'number' ? { kind: 'too_large', maxBytes } : { kind: 'too_large' };
    }
    case 'RATE_LIMITED':
      return { kind: 'rate_limited' };
    default:
      return error.status === 404
        ? { kind: 'not_found' }
        : { kind: 'other', messageKey: error.messageKey };
  }
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

function setDetail(queryClient: QueryClient, detail: PetDetail): void {
  queryClient.setQueryData(petKeys.detail(detail.pet.petId), detail);
  void queryClient.invalidateQueries({ queryKey: ['pets', 'list'] });
  // Identification and birth date feed the rabies status (009, FR-152).
  void queryClient.invalidateQueries({ queryKey: rabiesKeys.all });
}

/** Never cache a deny: after LIMIT_REACHED the pet limits are refetched, so no stale count/max stays shown. */
function refetchLimitsOnDeny(queryClient: QueryClient, error: unknown): void {
  if (petErrorState(error).kind === 'limit_reached') {
    void queryClient.invalidateQueries({ queryKey: ['pets', 'list'] });
  }
}

/** Identification feeds the rabies engine (009, FR-157): the pet's status and the dashboard slot are refreshed. */
function invalidateRabies(queryClient: QueryClient, petId: string): void {
  void queryClient.invalidateQueries({ queryKey: rabiesKeys.forPet(petId) });
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
}

function invalidateDetail(queryClient: QueryClient, petId: string): void {
  void queryClient.invalidateQueries({ queryKey: petKeys.detail(petId) });
  void queryClient.invalidateQueries({ queryKey: ['pets', 'list'] });
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

/** Active pets (one page: at most the active-pet limit). */
export function useActivePets(): UseQueryResult<PetPage> {
  return useQuery({
    queryKey: petKeys.list('active'),
    queryFn: ({ signal }) => apiRequest('/v1/pets?view=active', { schema: PetPageSchema, signal }),
  });
}

/** Archived pets, paginated by the signed cursor. */
export function useArchivedPets(): UseInfiniteQueryResult<InfiniteData<PetPage, string | null>> {
  return useInfiniteQuery({
    queryKey: petKeys.list('archived'),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ view: 'archived' });
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest(`/v1/pets?${query.toString()}`, { schema: PetPageSchema, signal });
    },
    getNextPageParam: (last) => last.nextCursor ?? null,
  });
}

export function usePet(petId: string): UseQueryResult<PetDetail> {
  return useQuery({
    queryKey: petKeys.detail(petId),
    queryFn: ({ signal }) => apiRequest(base(petId), { schema: PetDetailSchema, signal }),
  });
}

export function useCreatePet(): UseMutationResult<
  PetDetail,
  Error,
  { body: PetCreate; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      apiRequest('/v1/pets', {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: PetDetailSchema,
      }),
    onSuccess: (detail) => {
      setDetail(queryClient, detail);
    },
    onError: (error) => {
      refetchLimitsOnDeny(queryClient, error);
    },
  });
}

export function useUpdatePet(
  petId: string,
): UseMutationResult<PetDetail, Error, { version: number; update: PetUpdate }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, update }) =>
      apiRequest(base(petId), {
        method: 'PATCH',
        body: update,
        headers: { 'if-match': etagOf(version) },
        schema: PetDetailSchema,
      }),
    onSuccess: (detail) => {
      setDetail(queryClient, detail);
    },
  });
}

export function useChangePetStatus(
  petId: string,
): UseMutationResult<PetDetail, Error, { version: number; status: PetVisibleStatus }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, status }) =>
      apiRequest(`${base(petId)}/status`, {
        method: 'POST',
        body: { status },
        headers: { 'if-match': etagOf(version) },
        schema: PetDetailSchema,
      }),
    onSuccess: (detail) => {
      setDetail(queryClient, detail);
    },
    onError: (error) => {
      refetchLimitsOnDeny(queryClient, error);
    },
  });
}

/** Typed-name deletion (CL-12): 202, the pet disappears from every cache at once. */
export function useDeletePet(petId: string): UseMutationResult<PetDeletionAccepted, Error, string> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (confirmName) =>
      apiRequest(`${base(petId)}/deletion`, {
        method: 'POST',
        body: { confirmName },
        schema: PetDeletionAcceptedSchema,
      }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ['pets', 'detail', petId] });
      queryClient.removeQueries({ queryKey: petKeys.weights(petId) });
      void queryClient.invalidateQueries({ queryKey: ['pets', 'list'] });
    },
  });
}

// ---------------------------------------------------------------------------
// Identification and passport
// ---------------------------------------------------------------------------

export function useCheckIdentification(): UseMutationResult<
  IdentificationCheck,
  Error,
  IdentificationCheckRequest
> {
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/pets/identification-check', {
        method: 'POST',
        body,
        schema: IdentificationCheckResponseSchema,
      }),
  });
}

/** `version` is omitted to create, set (from the cached identification) to update. */
export function usePutIdentification(
  petId: string,
): UseMutationResult<
  IdentificationSaved,
  Error,
  { version?: number; identification: IdentificationInput }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, identification }) =>
      apiRequest(`${base(petId)}/identification`, {
        method: 'PUT',
        body: identification,
        ...(version === undefined ? {} : { headers: { 'if-match': etagOf(version) } }),
        schema: IdentificationSavedSchema,
      }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
      invalidateRabies(queryClient, petId);
    },
  });
}

export function useDeleteIdentification(
  petId: string,
): UseMutationResult<void, Error, { version: number }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version }) =>
      apiRequest<void>(`${base(petId)}/identification`, {
        method: 'DELETE',
        headers: { 'if-match': etagOf(version) },
      }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
      invalidateRabies(queryClient, petId);
    },
  });
}

export function usePutPassport(
  petId: string,
): UseMutationResult<PassportView, Error, { version?: number; passport: PassportInput }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version, passport }) =>
      apiRequest(`${base(petId)}/passport`, {
        method: 'PUT',
        body: passport,
        ...(version === undefined ? {} : { headers: { 'if-match': etagOf(version) } }),
        schema: PassportViewSchema,
      }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
    },
  });
}

export function useDeletePassport(
  petId: string,
): UseMutationResult<void, Error, { version: number }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version }) =>
      apiRequest<void>(`${base(petId)}/passport`, {
        method: 'DELETE',
        headers: { 'if-match': etagOf(version) },
      }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
    },
  });
}

// ---------------------------------------------------------------------------
// Photo
// ---------------------------------------------------------------------------

export type PhotoUploadOutcome =
  | { outcome: 'ready'; photo: PetPhoto }
  | { outcome: 'rejected'; reason: 'too_large' | 'unsupported_type' | PhotoRejectReasonName }
  /** Still processing after the 120 s poll limit: the photo appears later, nothing is lost. */
  | { outcome: 'processing'; photoId: string };

type PhotoRejectReasonName =
  'infected' | 'scan_error' | 'unsupported' | 'pet_not_active' | 'superseded';

/** The storage POST failed (network or a refusal by the bucket). */
export class PhotoUploadError extends Error {
  constructor(readonly status: number) {
    super('photo_upload_failed');
    this.name = 'PhotoUploadError';
  }
}

export interface UploadPetPhotoOptions {
  /** Cancels the slot request, the storage POST and the poll (for example on unmount). */
  signal?: AbortSignal;
  /** Overrides the poll timing (tests only). */
  pollIntervalMs?: number;
  pollMaxMs?: number;
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Uploads a pet photo: slot request, presigned POST (`fields` first, then `file`, as S3 requires), then a
 * status poll every 2 s for at most 120 s. `crop` uses the T007 definition (fractions of the oriented image,
 * `size` of the shorter side). Never loops forever: the poll is bounded by time and by iteration count.
 */
export async function uploadPetPhoto(
  petId: string,
  file: File,
  crop?: Crop,
  options: UploadPetPhotoOptions = {},
): Promise<PhotoUploadOutcome> {
  const { signal } = options;
  const interval = options.pollIntervalMs ?? PHOTO_TIMING.pollIntervalMs;
  const maxMs = options.pollMaxMs ?? PHOTO_TIMING.pollMaxMs;
  const contentType = PHOTO_CONTENT_TYPES.find((type) => type === file.type);
  if (!contentType) return { outcome: 'rejected', reason: 'unsupported_type' };
  if (!isPhotoSizeAllowed(file.size)) return { outcome: 'rejected', reason: 'too_large' };

  let slot: z.infer<typeof PhotoUploadSlotSchema>;
  try {
    slot = await apiRequest(`${base(petId)}/photo/uploads`, {
      method: 'POST',
      body: { contentType, sizeBytes: file.size, ...(crop ? { crop } : {}) },
      schema: PhotoUploadSlotSchema,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 413) {
      return { outcome: 'rejected', reason: 'too_large' };
    }
    throw error;
  }

  const form = new FormData();
  for (const [name, value] of Object.entries(slot.upload.fields)) form.append(name, value);
  form.append('file', file);
  let stored: Response;
  try {
    stored = await fetch(slot.upload.url, {
      method: 'POST',
      body: form,
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new PhotoUploadError(0);
  }
  if (!stored.ok) throw new PhotoUploadError(stored.status);

  const maxPolls = Math.ceil(maxMs / interval);
  let elapsed = 0;
  for (let i = 0; i < maxPolls && elapsed < maxMs; i += 1) {
    await sleep(interval, signal);
    elapsed += interval;
    const status = await apiRequest(
      `${base(petId)}/photo/uploads/${encodeURIComponent(slot.photoId)}`,
      { schema: PhotoUploadStatusSchema, ...(signal ? { signal } : {}) },
    );
    if (status.status === 'ready' && status.photo) {
      return { outcome: 'ready', photo: status.photo };
    }
    if (status.status === 'rejected') {
      return { outcome: 'rejected', reason: status.reason ?? 'unsupported' };
    }
  }
  return { outcome: 'processing', photoId: slot.photoId };
}

export function useUploadPetPhoto(
  petId: string,
): UseMutationResult<PhotoUploadOutcome, Error, { file: File; crop?: Crop; signal?: AbortSignal }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ file, crop, signal }) =>
      uploadPetPhoto(petId, file, crop, signal ? { signal } : {}),
    // Also on "processing": the photo may have landed meanwhile.
    onSettled: () => {
      invalidateDetail(queryClient, petId);
    },
  });
}

/** Changes the crop of the current photo (re-rendered from the sanitised source). */
export function useCropPhoto(
  petId: string,
): UseMutationResult<PetPhoto, Error, { photoId: string; crop: Crop }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest(`${base(petId)}/photo/crop`, { method: 'PUT', body, schema: PetPhotoSchema }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
    },
  });
}

export function useDeletePhoto(petId: string): UseMutationResult<void, Error, void> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<void>(`${base(petId)}/photo`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateDetail(queryClient, petId);
    },
  });
}

// ---------------------------------------------------------------------------
// Weights
// ---------------------------------------------------------------------------

export function useWeights(
  petId: string,
  range: { from?: string; to?: string } = {},
): UseQueryResult<WeightList> {
  return useQuery({
    queryKey: petKeys.weightRange(petId, range.from, range.to),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams();
      if (range.from) query.set('from', range.from);
      if (range.to) query.set('to', range.to);
      const qs = query.toString();
      return apiRequest(`${base(petId)}/weights${qs ? `?${qs}` : ''}`, {
        schema: WeightListSchema,
        signal,
      });
    },
  });
}

export function useAddWeight(
  petId: string,
): UseMutationResult<WeightEntry, Error, { body: WeightInput; idempotencyKey: string }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      apiRequest(`${base(petId)}/weights`, {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: WeightEntrySchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: petKeys.weights(petId) });
    },
    onError: (error) => {
      if (petErrorState(error).kind === 'limit_reached') {
        void queryClient.invalidateQueries({ queryKey: petKeys.weights(petId) });
      }
    },
  });
}

export function useUpdateWeight(
  petId: string,
): UseMutationResult<WeightEntry, Error, { weightId: string; version: number; body: WeightInput }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ weightId, version, body }) =>
      apiRequest(`${base(petId)}/weights/${encodeURIComponent(weightId)}`, {
        method: 'PUT',
        body,
        headers: { 'if-match': etagOf(version) },
        schema: WeightEntrySchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: petKeys.weights(petId) });
    },
    onError: (error) => {
      if (petErrorState(error).kind === 'limit_reached') {
        void queryClient.invalidateQueries({ queryKey: petKeys.weights(petId) });
      }
    },
  });
}

export function useDeleteWeight(
  petId: string,
): UseMutationResult<void, Error, { weightId: string; version: number }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ weightId, version }) =>
      apiRequest<void>(`${base(petId)}/weights/${encodeURIComponent(weightId)}`, {
        method: 'DELETE',
        headers: { 'if-match': etagOf(version) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: petKeys.weights(petId) });
    },
  });
}
