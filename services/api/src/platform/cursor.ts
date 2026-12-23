// Signed pagination cursors [FR-194] [NFR-010] (global data model §10).
// `cursor = base64url(JSON { v: 1, q, k }) + "." + base64url(HMAC-SHA256(key, payload))`. `q` fingerprints the route,
// caller and filters; `k` is the DynamoDB `LastEvaluatedKey`. A bad signature, another query, another partition
// or an unknown version gives 400 `INVALID_CURSOR`. The key is the SSM SecureString `/truffe-pet-health/<env>/api/cursor-hmac-key`
// (Powertools Parameters, 5-min cache). Never log a cursor or the key.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { clearCaches } from '@aws-lambda-powertools/parameters';
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';
import { InvalidCursorError } from './errors.ts';

/** Cache duration of the SSM parameter, in seconds (5 min). */
export const CURSOR_KEY_CACHE_SECONDS = 300;

/** Current cursor format version (`v`). */
export const CURSOR_VERSION = 1;

/** Partition attributes of a `LastEvaluatedKey` that can match the partition about to be queried. */
const PARTITION_ATTRIBUTES = ['PK', 'GSI1PK', 'GSI2PK'] as const;

export type CursorKey = Record<string, unknown>;

export interface CursorPayload {
  readonly v: number;
  readonly q: string;
  readonly k: CursorKey;
}

export interface DecodeExpectation {
  /** Fingerprint of the current route, caller and filters. */
  readonly q: string;
  /** Partition value the next query will read (`PK`, `GSI1PK` or `GSI2PK` of the decoded key must equal it). */
  readonly partitionKey: string;
}

/** SSM parameter name of the cursor key for the current environment (`APP_ENV`). */
export const cursorKeyParameterName = (): string => {
  const env = process.env.APP_ENV;
  if (!env) throw new Error('Missing environment variable APP_ENV');
  return `/truffe-pet-health/${env}/api/cursor-hmac-key`;
};

const loadKey = async (): Promise<Buffer> => {
  const value = await getParameter(cursorKeyParameterName(), {
    decrypt: true,
    maxAge: CURSOR_KEY_CACHE_SECONDS,
  });
  if (!value) throw new Error('cursor-hmac-key parameter is empty');
  return Buffer.from(value, 'utf8');
};

const sign = (key: Buffer, payload: string): Buffer =>
  createHmac('sha256', key).update(payload).digest();

const invalid = (reason: string): InvalidCursorError =>
  // The reason stays in `cause` (logs only); it holds no cursor content.
  new InvalidCursorError({ cause: new Error(reason) });

/** Test helper: forgets the cached key. */
export const resetCursorKeyCache = (): void => {
  clearCaches();
};

/** Builds the signed opaque cursor of a `LastEvaluatedKey`. */
export const encodeCursor = async (input: { q: string; k: CursorKey }): Promise<string> => {
  const key = await loadKey();
  const payload = Buffer.from(
    JSON.stringify({ v: CURSOR_VERSION, q: input.q, k: input.k }),
    'utf8',
  ).toString('base64url');
  return `${payload}.${sign(key, payload).toString('base64url')}`;
};

/** Verifies a cursor and returns its `ExclusiveStartKey`; any mismatch throws `InvalidCursorError`. */
export const decodeCursor = async (
  cursor: string,
  expected: DecodeExpectation,
): Promise<CursorKey> => {
  const parts = cursor.split('.');
  if (parts.length !== 2) throw invalid('malformed cursor');
  const [payload = '', signature = ''] = parts;
  const key = await loadKey();
  const given = Buffer.from(signature, 'base64url');
  const wanted = sign(key, payload);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    throw invalid('bad signature');

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalid('payload is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid('payload is not an object');
  const { v, q, k } = parsed as Record<string, unknown>;
  if (v !== CURSOR_VERSION) throw invalid('unsupported version');
  if (q !== expected.q) throw invalid('query mismatch');
  if (typeof k !== 'object' || k === null || Array.isArray(k)) throw invalid('missing key');
  const lastKey = k as CursorKey;
  if (!PARTITION_ATTRIBUTES.some((name) => lastKey[name] === expected.partitionKey))
    throw invalid('partition mismatch');
  return lastKey;
};
