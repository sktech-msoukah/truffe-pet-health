import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  fetchWithRetry,
  isHttpsRedirect,
  isNoStore,
  parseCsp,
  securityHeaderViolations,
} from '../support/smoke-http.ts';

const GOOD_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(self), geolocation=(), microphone=(), payment=()',
};

function headersWith(overrides: Record<string, string | null>): Headers {
  const merged: Record<string, string> = { ...GOOD_HEADERS };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) delete merged[name];
    else merged[name] = value;
  }
  return new Headers(merged);
}

describe('smoke header assertions [PFR-026] [PLT-03]', () => {
  it('[PLT-03] accepts the compliant header set', () => {
    expect(securityHeaderViolations(headersWith({}))).toEqual([]);
  });

  it.each([
    ['strict-transport-security', null, /Strict-Transport-Security missing/],
    ['strict-transport-security', 'max-age=300; includeSubDomains', /max-age/],
    ['strict-transport-security', 'max-age=63072000', /includeSubDomains/],
    ['content-security-policy', null, /Content-Security-Policy missing/],
    [
      'content-security-policy',
      "script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      /unsafe-inline/,
    ],
    [
      'content-security-policy',
      "script-src 'self' 'unsafe-eval'; frame-ancestors 'none'",
      /unsafe-eval/,
    ],
    ['content-security-policy', "script-src 'self'", /frame-ancestors/],
    ['x-content-type-options', null, /nosniff/],
    ['x-frame-options', 'SAMEORIGIN', /DENY/],
    ['referrer-policy', 'no-referrer', /Referrer-Policy/],
    ['permissions-policy', null, /Permissions-Policy/],
  ] as const)('[PLT-03] rejects %s = %s', (name, value, expected) => {
    const problems = securityHeaderViolations(headersWith({ [name]: value }));
    expect(problems.join('\n')).toMatch(expected);
  });

  it('[PLT-03] parseCsp splits directives and sources', () => {
    expect(parseCsp("default-src 'self'; frame-ancestors 'none'").get('frame-ancestors')).toEqual([
      "'none'",
    ]);
  });

  it('[PLT-03] isNoStore matches the no-store directive only', () => {
    expect(isNoStore(new Headers({ 'cache-control': 'no-store' }))).toBe(true);
    expect(isNoStore(new Headers({ 'cache-control': 'private, no-store, max-age=0' }))).toBe(true);
    expect(isNoStore(new Headers({ 'cache-control': 'no-cache' }))).toBe(false);
    expect(isNoStore(new Headers())).toBe(false);
  });
});

describe('smoke fetch helpers against an in-process server [PFR-026]', () => {
  let server: Server;
  let base = '';
  let flakyCalls = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(301, { location: 'https://example.test/' }).end();
      } else if (req.url === '/flaky') {
        flakyCalls += 1;
        res.writeHead(flakyCalls < 3 ? 503 : 200, GOOD_HEADERS).end('ok');
      } else {
        res.writeHead(200, GOOD_HEADERS).end('ok');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('[PFR-026] retries 5xx responses until accepted', async () => {
    const res = await fetchWithRetry(
      `${base}/flaky`,
      {},
      { attempts: 5, delayMs: 5, accept: (r) => r.status === 200 },
    );
    expect(res.status).toBe(200);
    expect(flakyCalls).toBe(3);
  });

  it('[PFR-026] returns the last response when never accepted, without following redirects', async () => {
    const res = await fetchWithRetry(
      `${base}/redirect`,
      {},
      { attempts: 2, delayMs: 5, accept: () => false },
    );
    expect(res.status).toBe(301);
    expect(isHttpsRedirect(res)).toBe(true);
  });

  it('[PLT-03] real HTTP response headers satisfy the assertions', async () => {
    const res = await fetchWithRetry(`${base}/`);
    expect(securityHeaderViolations(res.headers)).toEqual([]);
  });
});
