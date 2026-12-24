// Email HMAC key (SSM SecureString) and HKDF-SHA-256 subkeys (plan D3), email normalisation, subject hashes
// and IP prefixes [FR-005] [FR-008] [NFR-011] [NFR-013]. Never log the key, emails or IP addresses.
import { createHmac, hkdfSync } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { clearCaches } from '@aws-lambda-powertools/parameters';
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';

export type SubkeyLabel = 'email-lookup' | 'rate-subject' | 'deletion-evidence' | 'unsubscribe';

/** Cache duration of the SSM parameter, in seconds (5 min). */
export const KEY_CACHE_SECONDS = 300;

interface CachedKeys {
  readonly expiresAt: number;
  readonly keys: Readonly<Record<SubkeyLabel, Buffer>>;
}

let cache: Promise<CachedKeys> | undefined;
let cachedUntil = 0;

/** SSM parameter name of the root key for the current environment (`APP_ENV`). */
export const hmacKeyParameterName = (): string => {
  const env = process.env.APP_ENV;
  if (!env) throw new Error('Missing environment variable APP_ENV');
  return `/truffe-pet-health/${env}/api/email-hmac-key`;
};

const derive = (root: Buffer, label: SubkeyLabel): Buffer =>
  Buffer.from(hkdfSync('sha256', root, Buffer.alloc(0), label, 32));

const loadKeys = async (): Promise<CachedKeys> => {
  const value = await getParameter(hmacKeyParameterName(), {
    decrypt: true,
    maxAge: KEY_CACHE_SECONDS,
  });
  if (!value) throw new Error('email-hmac-key parameter is empty');
  const root = Buffer.from(value, 'utf8');
  return {
    expiresAt: Date.now() + KEY_CACHE_SECONDS * 1000,
    keys: {
      'email-lookup': derive(root, 'email-lookup'),
      'rate-subject': derive(root, 'rate-subject'),
      'deletion-evidence': derive(root, 'deletion-evidence'),
      unsubscribe: derive(root, 'unsubscribe'),
    },
  };
};

const subkey = async (label: SubkeyLabel): Promise<Buffer> => {
  if (!cache || Date.now() >= cachedUntil) {
    const pending = loadKeys();
    cache = pending;
    try {
      const loaded = await pending;
      cachedUntil = loaded.expiresAt;
    } catch (error) {
      if (cache === pending) cache = undefined;
      throw error;
    }
  }
  return (await cache).keys[label];
};

/** Test helper: forgets the cached key material. */
export const resetSecretsCache = (): void => {
  clearCaches();
  cache = undefined;
  cachedUntil = 0;
};

/** Trim, lower-case and NFC-normalise an email address. */
export const normaliseEmail = (email: string): string =>
  email.trim().toLowerCase().normalize('NFC');

/** Hex HMAC-SHA-256 of the normalised email with the `email-lookup` subkey (SIGNUP# key, PROFILE GSI2PK). */
export const emailHmac = async (email: string): Promise<string> =>
  createHmac('sha256', await subkey('email-lookup'))
    .update(normaliseEmail(email))
    .digest('hex');

/** Hex HMAC-SHA-256 of `<kind>:<value>` with the `rate-subject` subkey (rate-limit and abuse subjects). */
export const subjectHash = async (kind: string, value: string): Promise<string> =>
  createHmac('sha256', await subkey('rate-subject'))
    .update(`${kind}:${value}`)
    .digest('hex');

/** Hex HMAC-SHA-256 of a Cognito sub with the `deletion-evidence` subkey (DELETION# pseudonym, FR-027). */
export const deletionEvidenceHmac = async (sub: string): Promise<string> =>
  createHmac('sha256', await subkey('deletion-evidence'))
    .update(sub)
    .digest('hex');

/** Raw HMAC-SHA-256 of `data` with the `unsubscribe` subkey (004 one-click unsubscribe token, CL-20). */
export const unsubscribeHmac = async (data: string): Promise<Buffer> =>
  createHmac('sha256', await subkey('unsubscribe'))
    .update(data)
    .digest();

const expandIpv6 = (ip: string): number[] => {
  const zone = ip.indexOf('%');
  const bare = zone >= 0 ? ip.slice(0, zone) : ip;
  let text = bare;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.split('.').map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', rest] = text.split('::');
  const headParts = head ? head.split(':') : [];
  const restParts = rest === undefined ? [] : rest ? rest.split(':') : [];
  const missing = rest === undefined ? 0 : 8 - headParts.length - restParts.length;
  return [...headParts, ...Array<string>(missing).fill('0'), ...restParts].map((g) =>
    parseInt(g, 16),
  );
};

/**
 * Network prefix of an IP address: /24 for IPv4 (`203.0.113.0/24`), /64 for IPv6 (`2001:db8:1:2::/64`).
 * IPv4-mapped IPv6 addresses count as IPv4. Returns `unknown` for anything that is not an IP address.
 */
export const ipPrefix = (ip: string): string => {
  const value = ip.trim();
  if (isIPv4(value)) return `${value.split('.').slice(0, 3).join('.')}.0/24`;
  if (isIPv6(value)) {
    const groups = expandIpv6(value);
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      const hi = groups[6] ?? 0;
      const lo = groups[7] ?? 0;
      return `${hi >> 8}.${hi & 255}.${lo >> 8}.0/24`;
    }
    return `${groups
      .slice(0, 4)
      .map((g) => g.toString(16))
      .join(':')}::/64`;
  }
  return 'unknown';
};
