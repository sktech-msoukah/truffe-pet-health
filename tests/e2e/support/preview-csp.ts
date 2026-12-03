// The CSP the e2e preview server sends [NFR-009]: the dev fallback-mode value of the CloudFront
// response headers policy, built by the same function as infra/lib/stacks/web-stack.ts.
//
// `upgrade-insecure-requests` is removed on purpose: the preview server serves plain HTTP on
// 127.0.0.1. WebKit applies that directive even to localhost and rewrites every subresource to
// https://127.0.0.1, which fails. Production is HTTPS-only behind CloudFront and keeps the
// directive; every other directive stays byte-identical to the production policy.
import { contentSecurityPolicy } from '../../../infra/lib/csp.ts';

export const PLAIN_HTTP_EXCLUDED_DIRECTIVE = 'upgrade-insecure-requests';

export const PRODUCTION_PREVIEW_CSP: string = contentSecurityPolicy({
  project: 'truffe-pet-health',
  envName: 'dev',
  account: '000000000000',
  stackPrefix: 'TruffePetHealth-Dev',
  region: 'eu-west-1',
  domainMode: false,
  apiHost: undefined,
});

export const PREVIEW_CSP: string = PRODUCTION_PREVIEW_CSP.split('; ')
  .filter((directive) => directive !== PLAIN_HTTP_EXCLUDED_DIRECTIVE)
  .join('; ');
