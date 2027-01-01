// Rate limits of the document routes [NFR-011]: upload per account and per IP, writes per account.
import {
  DOCUMENT_RATE_LIMITS,
  DOCUMENT_RATE_SCOPES,
} from '@truffe-pet-health/shared/documents/limits';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';

export const DOCUMENT_UPLOAD_SUB_RATE_LIMIT: RateLimitOptions = {
  scope: DOCUMENT_RATE_SCOPES.uploadPerAccount,
  key: 'sub',
  ...DOCUMENT_RATE_LIMITS.uploadPerAccount,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};

export const DOCUMENT_UPLOAD_IP_RATE_LIMIT: RateLimitOptions = {
  scope: DOCUMENT_RATE_SCOPES.uploadPerIp,
  key: 'ip',
  ...DOCUMENT_RATE_LIMITS.uploadPerIp,
  failOpen: false, // CL-26: paid/abusable scope, 503 when the limiter store is down
};

export const DOCUMENT_WRITE_RATE_LIMIT: RateLimitOptions = {
  scope: DOCUMENT_RATE_SCOPES.writePerAccount,
  key: 'sub',
  ...DOCUMENT_RATE_LIMITS.writePerAccount,
};
