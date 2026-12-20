// Sign-in lockout [FR-008] [US-003] [NFR-011]: pure decision plus the conditional updates of
// data-model.md §2.2. No read-modify-write: every step is one conditional UpdateItem, so concurrent
// attempts cannot lose a count. Items hold no email address (unknown users are keyed by the email HMAC).
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { type DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { TTL_SECONDS, ttlFrom, type PrimaryKey } from '@truffe-pet-health/shared/model/keys';

export interface LockoutState {
  /** Count after this attempt was registered. */
  failedAttempts: number;
  /** ISO instant, present once the 5th attempt was registered. */
  lockedUntil?: string;
}

export interface LockoutDecision {
  /** The attempt may proceed to Cognito. */
  allow: boolean;
  /** `lockedUntil` must be written (the attempt reached the limit). */
  lock: boolean;
}

/** True while `lockedUntil` is in the future (ISO strings from `toISOString`, so compared as instants). */
export const isLocked = (lockedUntil: string | undefined, now: Date): boolean =>
  lockedUntil !== undefined && Date.parse(lockedUntil) > now.getTime();

/**
 * Pure decision after an attempt was counted. The attempt that reaches the limit (the 5th) is allowed and
 * locks the account; any later attempt (6th, or a concurrent one counted above the limit) is denied.
 */
export const decideLockout = (
  state: LockoutState,
  now: Date,
  limit: number = IDENTITY_LIMITS.lockout.limit,
): LockoutDecision => {
  if (isLocked(state.lockedUntil, now)) return { allow: false, lock: false };
  if (state.failedAttempts > limit) return { allow: false, lock: true };
  return { allow: true, lock: state.failedAttempts === limit };
};

export interface LockoutDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
  now?: () => Date;
}

export interface AttemptResult {
  allowed: boolean;
  failedAttempts: number;
}

const isConditionFailure = (error: unknown): boolean =>
  error instanceof ConditionalCheckFailedException ||
  (error as { name?: string } | undefined)?.name === 'ConditionalCheckFailedException';

/**
 * Registers one sign-in attempt on `key` (`keys.signInLockout(sub)` or `keys.unknownSignInLockout(hmac)`)
 * and returns whether it may proceed.
 * 1. `lockedUntil` in the future: denied, nothing written.
 * 2. `lockedUntil` in the past: `failedAttempts = 1`, `lockedUntil` removed (the window restarts).
 * 3. Otherwise `ADD failedAttempts 1`; the 5th attempt sets `lockedUntil = now + 15 min`.
 */
export async function registerAttempt(key: PrimaryKey, deps: LockoutDeps): Promise<AttemptResult> {
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const nowSec = Math.floor(now.getTime() / 1000);
  const expiresAt = ttlFrom(now, TTL_SECONDS.lockout);
  const base = { TableName: deps.tableName, Key: key, ReturnValues: 'ALL_NEW' as const };
  let state: LockoutState;
  try {
    const counted = await deps.client.send(
      new UpdateCommand({
        ...base,
        UpdateExpression:
          'SET entityType = :type, lastAttemptAt = :now, expiresAt = :ttl ADD failedAttempts :one',
        ConditionExpression:
          'attribute_not_exists(lockedUntil) AND (attribute_not_exists(expiresAt) OR expiresAt > :nowSec)',
        ExpressionAttributeValues: {
          ':type': 'SignInLockout',
          ':now': nowIso,
          ':ttl': expiresAt,
          ':one': 1,
          ':nowSec': nowSec,
        },
      }),
    );
    state = toState(counted.Attributes);
  } catch (error) {
    if (!isConditionFailure(error)) throw error;
    // A lock exists: either still active (deny) or expired (restart at 1), decided atomically.
    try {
      const restarted = await deps.client.send(
        new UpdateCommand({
          ...base,
          UpdateExpression:
            'SET failedAttempts = :one, lastAttemptAt = :now, expiresAt = :ttl REMOVE lockedUntil',
          ConditionExpression: 'lockedUntil <= :now OR expiresAt <= :nowSec',
          ExpressionAttributeValues: {
            ':one': 1,
            ':now': nowIso,
            ':ttl': expiresAt,
            ':nowSec': nowSec,
          },
        }),
      );
      state = toState(restarted.Attributes);
    } catch (inner) {
      if (!isConditionFailure(inner)) throw inner;
      return { allowed: false, failedAttempts: IDENTITY_LIMITS.lockout.limit };
    }
  }
  const decision = decideLockout(state, now);
  if (decision.lock) await lockAccount(key, deps, now);
  return { allowed: decision.allow, failedAttempts: state.failedAttempts };
}

const lockAccount = async (key: PrimaryKey, deps: LockoutDeps, now: Date): Promise<void> => {
  const lockedUntil = new Date(
    now.getTime() + IDENTITY_LIMITS.lockout.windowSec * 1000,
  ).toISOString();
  try {
    await deps.client.send(
      new UpdateCommand({
        TableName: deps.tableName,
        Key: key,
        UpdateExpression: 'SET lockedUntil = :until',
        ConditionExpression: 'failedAttempts >= :limit AND attribute_not_exists(lockedUntil)',
        ExpressionAttributeValues: {
          ':until': lockedUntil,
          ':limit': IDENTITY_LIMITS.lockout.limit,
        },
      }),
    );
  } catch (error) {
    if (!isConditionFailure(error)) throw error; // already locked by a concurrent attempt
  }
};

const toState = (attributes: Record<string, unknown> | undefined): LockoutState => {
  const failedAttempts = Number(attributes?.failedAttempts ?? 0);
  const lockedUntil = attributes?.lockedUntil;
  return { failedAttempts, ...(typeof lockedUntil === 'string' && { lockedUntil }) };
};
