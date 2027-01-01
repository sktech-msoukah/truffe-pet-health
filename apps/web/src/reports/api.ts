// Health summary data layer of 011 [FR-177] [FR-178]: `POST /v1/pets/{petId}/summary` answers the PDF (binary).
// Nothing is cached or stored: the owner name and phone live only in this request.
import { type SummaryRequest } from '@truffe-pet-health/shared/api/reports';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { ApiClientError, apiRequest } from '../api/client.ts';

export type SummaryFailure =
  | { kind: 'rate_limited'; minutes?: number }
  | { kind: 'too_large' }
  | { kind: 'unavailable' }
  | { kind: 'not_found' }
  | { kind: 'failed' };

export const summaryPdfPath = (petId: string): string =>
  `/v1/pets/${encodeURIComponent(petId)}/summary`;

/** Requests the PDF as a blob (CL-02). */
export function requestSummaryPdf(petId: string, body: SummaryRequest): Promise<Blob> {
  return apiRequest<Blob>(summaryPdfPath(petId), {
    method: 'POST',
    body,
    blob: true,
    headers: { accept: 'application/pdf' },
  });
}

export function useGenerateSummary(petId: string): UseMutationResult<Blob, Error, SummaryRequest> {
  return useMutation({ mutationFn: (body) => requestSummaryPdf(petId, body) });
}

/** Maps a failed generation to the words of `reports:result.*`. */
export function summaryFailure(error: unknown): SummaryFailure {
  if (!(error instanceof ApiClientError)) return { kind: 'failed' };
  if (error.status === 429 || error.code === 'RATE_LIMITED') {
    return error.retryAfterSeconds === undefined
      ? { kind: 'rate_limited' }
      : { kind: 'rate_limited', minutes: Math.max(1, Math.ceil(error.retryAfterSeconds / 60)) };
  }
  if (error.status === 404) return { kind: 'not_found' };
  if (error.status === 503) {
    return error.details?.reason === 'summary_too_large'
      ? { kind: 'too_large' }
      : { kind: 'unavailable' };
  }
  if (error.code === 'NETWORK') return { kind: 'unavailable' };
  return { kind: 'failed' };
}

/** CL-09 file name `truffe-<slug of the pet name>-<yyyy-mm-dd>.pdf`. */
export function summaryFileName(petName: string, now: Date = new Date()): string {
  const slug = petName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `truffe-${slug || 'pet'}-${now.toISOString().slice(0, 10)}.pdf`;
}
