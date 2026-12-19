// Settings API calls [US-005] [US-006] [FR-010] [FR-012] [FR-015]: typed over the shared schemas.
import {
  MfaStateResponseSchema,
  type ChangePasswordRequest,
  type MfaDisableRequest,
  type MfaStateResponse,
} from '@truffe-pet-health/shared/api/me';
import { apiRequest } from '../../api/client.ts';

/** `POST /v1/me/password` (204). */
export function changePassword(body: ChangePasswordRequest): Promise<void> {
  return apiRequest<void>('/v1/me/password', { method: 'POST', body });
}

/** `POST /v1/me/sign-out-all` (204). */
export function signOutAllDevices(): Promise<void> {
  return apiRequest<void>('/v1/me/sign-out-all', { method: 'POST' });
}

/** `POST /v1/me/mfa/sync`: records the state Cognito now holds (enable flow). */
export function syncMfa(): Promise<MfaStateResponse> {
  return apiRequest('/v1/me/mfa/sync', { method: 'POST', schema: MfaStateResponseSchema });
}

/** `POST /v1/me/mfa/disable`: password + current code. */
export function disableMfa(body: MfaDisableRequest): Promise<MfaStateResponse> {
  return apiRequest('/v1/me/mfa/disable', { method: 'POST', body, schema: MfaStateResponseSchema });
}
