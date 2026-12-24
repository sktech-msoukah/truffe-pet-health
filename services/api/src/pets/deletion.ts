// POST /v1/pets/{petId}/deletion [US-022] [FR-055] [FR-099] [NFR-014] [NFR-034] (CL-12, plan D9, D15, transaction 003-F).
// The typed name must equal the stored name after trim and NFC (case-sensitive), else 400 `confirm_name_mismatch` and
// nothing changes. One TransactWriteItems sets `status = deleting` (GSI1 `PET#deleting#`, GSI2 `PETPURGE`) with the
// condition `ownerId = :sub AND status <> deleting AND name = :name` (a rename in between is re-checked, bounded), and
// decrements `activePets` when the pet was active. Then `StartExecution` (name = petId, one retry); a failure is logged
// and left to the daily reconciler: the answer stays 202. Allowed whatever the pet status. Ids and statuses only.
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { confirmNameMatches } from '@truffe-pet-health/shared/api/pets';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, gsi1, gsi2, keys } from '@truffe-pet-health/shared/model/keys';
import { writeAudit } from '../platform/audit.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { retryBackoff } from './common.ts';
import { startPetPurgeExecution, type StartPurge } from './deletion-sfn.ts';

/** Bounded re-checks after a concurrent write (rename, throttling) on the pet. */
const MAX_ATTEMPTS = 3;

export interface DeletePetInput {
  sub: string;
  petId: string;
  confirmName: string;
  correlationId: string;
}
export interface DeletePetResult {
  petId: string;
  status: 'deleting';
}
export interface DeletionDeps {
  now?: () => Date;
  startPurge?: StartPurge;
}

export const confirmNameMismatch = (): ValidationError =>
  new ValidationError({
    details: { issues: [{ path: ['confirmName'], code: 'confirm_name_mismatch' }] },
  });

async function startWithRetry(start: StartPurge, sub: string, petId: string): Promise<boolean> {
  for (let n = 1; n <= 2; n += 1) {
    try {
      await start({ name: petId, input: { sub, petId } });
      return true;
    } catch (error) {
      logger.error('pet purge start failed', {
        event: 'PetPurgeStartFailed',
        petId,
        attempt: n,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
  return false;
}

export async function deletePet(
  input: DeletePetInput,
  deps: DeletionDeps = {},
): Promise<DeletePetResult> {
  const { sub, petId, confirmName, correlationId } = input;
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  let committed = false;
  for (let n = 1; n <= MAX_ATTEMPTS && !committed; n += 1) {
    const pet = await loadOwnedPet(sub, petId);
    const name = String(pet.name);
    if (!confirmNameMatches(confirmName, name)) throw confirmNameMismatch();
    const wasActive = pet.status === 'active';
    try {
      await getDocClient().send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: mainTableName(),
                Key: keys.pet(petId),
                UpdateExpression:
                  'SET #status = :deleting, #g1 = :g1sk, #g2pk = :g2pk, #g2sk = :g2sk, deletionRequestedAt = :now, #u = :now',
                ConditionExpression: 'ownerId = :sub AND #status = :from AND #name = :name',
                ExpressionAttributeNames: {
                  '#status': 'status',
                  '#name': 'name',
                  '#g1': ATTR.GSI1SK,
                  '#g2pk': ATTR.GSI2PK,
                  '#g2sk': ATTR.GSI2SK,
                  '#u': ATTR.UPDATED_AT,
                },
                ExpressionAttributeValues: {
                  ':deleting': 'deleting',
                  ':g1sk': gsi1.pet(sub, 'deleting', petId).GSI1SK,
                  ':g2pk': gsi2.petPurgePending(nowIso, petId).GSI2PK,
                  ':g2sk': gsi2.petPurgePending(nowIso, petId).GSI2SK,
                  ':now': nowIso,
                  ':sub': sub,
                  ':name': name,
                  ':from': pet.status,
                },
                ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
              },
            },
            ...(wasActive
              ? [
                  {
                    Update: {
                      TableName: mainTableName(),
                      Key: keys.userCounters(sub),
                      UpdateExpression: 'ADD activePets :minusOne',
                      ExpressionAttributeValues: { ':minusOne': -1 },
                    },
                  },
                ]
              : []),
          ],
        }),
      );
      committed = true;
    } catch (error) {
      const reason = cancellationReasons(error)[0];
      if (reason === undefined) throw error;
      if (hasRetryableCancellation(error)) {
        if (n === MAX_ATTEMPTS) throw new ServiceUnavailableError({ cause: error });
        await retryBackoff(n);
        continue;
      }
      if (reason.code === 'ConditionalCheckFailed') {
        if (reason.item?.ownerId !== sub) throw new NotFoundError();
        if (reason.item.status === 'deleting') throw new NotFoundError();
        if (n === MAX_ATTEMPTS) throw new ServiceUnavailableError({ cause: error });
        continue; // renamed in between: re-read and compare again
      }
      throw error;
    }
  }
  if (!committed) throw new NotFoundError();
  await writeAudit(
    {
      action: AuditAction.PET_DELETION_REQUESTED,
      actorId: sub,
      targetType: 'pet',
      targetId: petId,
      correlationId,
    },
    { bestEffort: true },
  );
  await startWithRetry(deps.startPurge ?? startPetPurgeExecution, sub, petId);
  return { petId, status: 'deleting' };
}
