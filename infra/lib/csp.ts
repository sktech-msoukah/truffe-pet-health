// Content-Security-Policy of the web shell (plan D8). Single source for the CloudFront response
// headers policy (web-stack.ts) and the Playwright preview server (tests/e2e), so the shell is
// proven to run under the exact policy it ships. Plain strings only: no CDK import. [NFR-009]
import { bucketName, type NamingConfig } from './naming.ts';
import type { ResolvedConfig } from '../config/index.ts';

/** The subset of the resolved config the CSP needs. */
export type CspConfig = NamingConfig & Pick<ResolvedConfig, 'region' | 'domainMode' | 'apiHost'>;

/**
 * The CSP of plan D8, built only from literal strings (plan D7: Web depends on nothing but
 * EdgeCert, so no API or bucket token can appear here):
 * - API origin: `https://<apiHost>` in domain mode, any `execute-api` host of the region in
 *   fallback mode (the API id is only known after the Api stack is deployed);
 * - documents bucket host: deterministic `truffe-pet-health-<env>-documents-<acct>.s3.<region>...`.
 * No `unsafe-inline` / `unsafe-eval`, no localhost source (the CSP does not apply to `vite dev`).
 */
export function contentSecurityPolicy(config: CspConfig): string {
  const apiOrigin =
    config.domainMode && config.apiHost !== undefined
      ? `https://${config.apiHost}`
      : `https://*.execute-api.${config.region}.amazonaws.com`;
  const documentsOrigin = `https://${bucketName(config, 'documents')}.s3.${config.region}.amazonaws.com`;
  const cognitoOrigin = `https://cognito-idp.${config.region}.amazonaws.com`;
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob: ${documentsOrigin}`,
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin} ${cognitoOrigin} ${documentsOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}
