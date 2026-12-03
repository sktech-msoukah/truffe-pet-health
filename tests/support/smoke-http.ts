/** HTTP helpers and header assertions shared by the smoke suite and its local self-test [PFR-026] [PLT-03]. */

export interface RetryOptions {
  readonly attempts?: number;
  readonly delayMs?: number;
  readonly timeoutMs?: number;
  /** Returns true when the response is acceptable; otherwise the request is retried. */
  readonly accept?: (res: Response) => boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Global fetch with a per-request timeout and retries (CloudFront propagation right after a deploy
 * can return 403/404/5xx for a short while). Redirects are never followed.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryOptions = {},
): Promise<Response> {
  const attempts = options.attempts ?? 6;
  const delayMs = options.delayMs ?? 5_000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const accept =
    options.accept ?? ((res: Response): boolean => res.status < 500 && res.status !== 403);
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url, {
        redirect: 'manual',
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (accept(res) || attempt >= attempts) return res;
      await res.body?.cancel();
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await sleep(delayMs);
  }
}

/** Parses a CSP header into directive name -> source list. */
export function parseCsp(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const tokens = part
      .trim()
      .split(/\s+/)
      .filter((t) => t !== '');
    const [name, ...sources] = tokens;
    if (name !== undefined) directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

/** Returns the violations of the PLT-03 scenario 2 security headers (empty when compliant). */
export function securityHeaderViolations(headers: Headers): string[] {
  const problems: string[] = [];

  const hsts = headers.get('strict-transport-security');
  if (hsts === null) {
    problems.push('Strict-Transport-Security missing');
  } else {
    const maxAge = /max-age=(\d+)/i.exec(hsts);
    if (maxAge === null || Number(maxAge[1]) < 31_536_000) {
      problems.push(`HSTS max-age must be >= 31536000 (got "${hsts}")`);
    }
    if (!/includeSubDomains/i.test(hsts)) problems.push('HSTS must include includeSubDomains');
  }

  const csp = headers.get('content-security-policy');
  if (csp === null) {
    problems.push('Content-Security-Policy missing');
  } else {
    const directives = parseCsp(csp);
    const scriptSrc = directives.get('script-src') ?? directives.get('default-src');
    if (scriptSrc === undefined) {
      problems.push('CSP has no script-src or default-src');
    } else {
      for (const forbidden of ["'unsafe-inline'", "'unsafe-eval'"]) {
        if (scriptSrc.includes(forbidden)) problems.push(`CSP script-src contains ${forbidden}`);
      }
    }
    const frameAncestors = directives.get('frame-ancestors');
    if (frameAncestors?.length !== 1 || frameAncestors[0] !== "'none'") {
      problems.push("CSP must contain frame-ancestors 'none'");
    }
  }

  if (headers.get('x-content-type-options')?.toLowerCase() !== 'nosniff') {
    problems.push('X-Content-Type-Options must be nosniff');
  }
  if (headers.get('x-frame-options')?.toUpperCase() !== 'DENY') {
    problems.push('X-Frame-Options must be DENY');
  }
  if (headers.get('referrer-policy')?.toLowerCase() !== 'strict-origin-when-cross-origin') {
    problems.push('Referrer-Policy must be strict-origin-when-cross-origin');
  }
  const permissions = headers.get('permissions-policy');
  if (permissions === null || permissions.trim() === '')
    problems.push('Permissions-Policy missing');

  return problems;
}

/** True when the response is an HTML document. */
export function isHtml(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
}

/** True when Cache-Control carries the no-store directive. */
export function isNoStore(headers: Headers): boolean {
  return (headers.get('cache-control') ?? '')
    .toLowerCase()
    .split(',')
    .some((d) => d.trim() === 'no-store');
}

/** True for a redirect status whose Location is an https URL. */
export function isHttpsRedirect(res: Response): boolean {
  return (
    [301, 302, 307, 308].includes(res.status) &&
    (res.headers.get('location') ?? '').startsWith('https://')
  );
}
