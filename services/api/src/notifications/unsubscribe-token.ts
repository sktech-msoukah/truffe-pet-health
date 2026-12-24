// One-click unsubscribe token (CL-20, plan D8): base64url(JSON { v, sub, p, iat }) + '.' + base64url(HMAC-SHA-256)
// with the HKDF subkey `unsubscribe` of `api/email-hmac-key`. No expiry (OQ-7); revoked by key rotation.
// The token is never logged.
import { timingSafeEqual } from 'node:crypto';
import { unsubscribeHmac } from '../platform/secrets.ts';

export const UNSUBSCRIBE_PURPOSE = 'reminders';
const VERSION = 1;

export interface UnsubscribeClaims {
  readonly sub: string;
  /** Issued-at, seconds since the epoch. */
  readonly iat: number;
}

const b64u = (buf: Buffer): string => buf.toString('base64url');
/** Strict base64url alphabet only (no padding, no `+` or `/`). */
const B64U = /^[A-Za-z0-9_-]+$/;

/** Signs a token for `sub`. `now` is injectable for tests. */
export async function signUnsubscribeToken(sub: string, now: Date = new Date()): Promise<string> {
  const payload = b64u(
    Buffer.from(
      JSON.stringify({
        v: VERSION,
        sub,
        p: UNSUBSCRIBE_PURPOSE,
        iat: Math.floor(now.getTime() / 1000),
      }),
      'utf8',
    ),
  );
  return `${payload}.${b64u(await unsubscribeHmac(payload))}`;
}

/** Returns the claims of a valid token, `undefined` for any malformed or badly signed token (never throws on input). */
export async function verifyUnsubscribeToken(
  token: string,
): Promise<UnsubscribeClaims | undefined> {
  if (typeof token !== 'string' || token.length > 1024) return undefined;
  const parts = token.split('.');
  if (parts.length !== 2) return undefined;
  const [payload, signature] = parts as [string, string];
  if (!B64U.test(payload) || !B64U.test(signature)) return undefined;
  const expected = await unsubscribeHmac(payload);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (claims.v !== VERSION || claims.p !== UNSUBSCRIBE_PURPOSE) return undefined;
    if (typeof claims.sub !== 'string' || claims.sub === '') return undefined;
    if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) return undefined;
    return { sub: claims.sub, iat: claims.iat };
  } catch {
    return undefined;
  }
}
