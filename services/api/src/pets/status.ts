// POST /v1/pets/{petId}/status [US-022] [FR-054] [FR-057] [FR-099] [NFR-034] (CL-11, plan D10, D15, transaction 003-E).
// `If-Match` = META.version. One TransactWriteItems: Update META (status, GSI1SK, statusChangedAt, version + 1) and, when
// the active count moves, Update COUNTERS `activePets` (+1 on reactivation with the limit condition, -1 on archive).
// The same status is a 200 no-op (no write, no hook). The reactivation refusal is decided on fresh limits
// (`withFreshLimit`). Condition failures are read only through `platform/ddb-errors.ts`. `onPetStatusChanged` runs after
// the commit. Returns the resulting META item; the router maps it to `PetDetail`.
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { PetVisibleStatus } from '@truffe-pet-health/shared/api/pets';
import { ATTR, gsi1, keys, type PetStatus } from '@truffe-pet-health/shared/model/keys';
import { withFreshLimit } from '../platform/app-config.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import { retryBackoff } from './common.ts';
import { loadPetDetail } from './pets.ts';
import { onPetStatusChanged } from './hooks.ts';

/** Bounded retries on `TransactionConflict` / throttling cancellations. */
const MAX_ATTEMPTS = 3;

export interface ChangeStatusInput {
  sub: string;
  petId: string;
  status: PetVisibleStatus;
  /** `If-Match` already parsed to a version number. */
  expectedVersion: number;
}
export interface ChangeStatusResult {
  pet: PetMetaItem;
  changed: boolean;
}
export interface StatusDeps {
  now?: () => Date;
}

const isActive = (status: PetStatus): boolean => status === 'active';

type Attempt = 'done' | 'limit';

async function attempt(
  input: ChangeStatusInput,
  from: PetStatus,
  maxActivePets: number,
  nowIso: string,
): Promise<Attempt> {
  const { sub, petId, status, expectedVersion } = input;
  const delta = (isActive(status) ? 1 : 0) - (isActive(from) ? 1 : 0);
  const items: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> =
    [
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.pet(petId),
          UpdateExpression:
            'SET #status = :to, #g1 = :g1sk, statusChangedAt = :now, #u = :now, #v = :next',
          ConditionExpression: 'ownerId = :sub AND #v = :v AND #status = :from',
          ExpressionAttributeNames: {
            '#status': 'status',
            '#g1': ATTR.GSI1SK,
            '#u': ATTR.UPDATED_AT,
            '#v': ATTR.VERSION,
          },
          ExpressionAttributeValues: {
            ':to': status,
            ':g1sk': gsi1.pet(sub, status, petId).GSI1SK,
            ':now': nowIso,
            ':next': expectedVersion + 1,
            ':sub': sub,
            ':v': expectedVersion,
            ':from': from,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ];
  if (delta !== 0) {
    items.push({
      Update: {
        TableName: mainTableName(),
        Key: keys.userCounters(sub),
        UpdateExpression: 'ADD activePets :d',
        ...(delta > 0 && {
          ConditionExpression: 'attribute_not_exists(activePets) OR activePets < :max',
        }),
        ExpressionAttributeValues: { ':d': delta, ...(delta > 0 && { ':max': maxActivePets }) },
      },
    });
  }
  for (let n = 1; ; n += 1) {
    try {
      await getDocClient().send(new TransactWriteCommand({ TransactItems: items }));
      return 'done';
    } catch (error) {
      if (hasRetryableCancellation(error)) {
        if (n >= MAX_ATTEMPTS) throw new ServiceUnavailableError({ cause: error });
        await retryBackoff(n);
        continue;
      }
      const reasons = cancellationReasons(error);
      if (reasons.length === 0) throw error;
      if (reasons[0]?.code === 'ConditionalCheckFailed') {
        const current = reasons[0].item;
        if (current?.ownerId !== sub || current.status === 'deleting') throw new NotFoundError();
        if (current.status === status) return 'done'; // a concurrent identical change: no-op
        throw await versionConflict(sub, petId);
      }
      if (reasons[1]?.code === 'ConditionalCheckFailed') return 'limit';
      throw error;
    }
  }
}

/** 409 VERSION_CONFLICT with `details.current` = the current pet resource (contract, CL-10). */
async function versionConflict(sub: string, petId: string): Promise<ConflictError> {
  const fresh = await loadOwnedPet(sub, petId);
  const current = await loadPetDetail(sub, fresh, { consistent: true });
  return new ConflictError({ details: { current } });
}

export async function changePetStatus(
  input: ChangeStatusInput,
  deps: StatusDeps = {},
): Promise<ChangeStatusResult> {
  const { sub, petId, status, expectedVersion } = input;
  const pet = await loadOwnedPet(sub, petId);
  const from = pet.status;
  if (from === status) return { pet, changed: false };
  if (pet.version !== expectedVersion) {
    throw await versionConflict(sub, petId);
  }
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  let outcome: Attempt;
  if (isActive(status)) {
    let max = 0;
    const verdict = await withFreshLimit(async (limits) => {
      max = limits.maxActivePets;
      return (await attempt(input, from, limits.maxActivePets, nowIso)) === 'done';
    });
    if (!verdict.allowed) {
      throw new LimitReachedError({ details: { limit: 'active_pets', max } });
    }
    outcome = 'done';
  } else {
    outcome = await attempt(input, from, 0, nowIso);
  }
  if (outcome !== 'done') throw new LimitReachedError({ details: { limit: 'active_pets' } });
  await onPetStatusChanged({ sub, petId, from, to: status });
  return {
    pet: {
      ...pet,
      status,
      GSI1SK: gsi1.pet(sub, status, petId).GSI1SK,
      statusChangedAt: nowIso,
      updatedAt: nowIso,
      version: expectedVersion + 1,
    },
    changed: true,
  };
}
