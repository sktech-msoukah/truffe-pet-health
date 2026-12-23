// Passport routes (CL-07) [US-020] [US-021] [FR-050] [NFR-034].
// PUT|DELETE /v1/pets/{petId}/passport: one passport per pet, `PassportView` with `passportStatus` computed at read
// time (never stored). The passport id is deterministic from the pet id (`idFromKey(sub, 'passport', petId)`), so two
// concurrent first saves hit the same key and `attribute_not_exists(PK)` keeps a single passport (deviation from the
// "ULID generated at first save" of data-model.md section 2.3, same `Id26` format).
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  PassportInputSchema,
  PassportViewSchema,
  PetIdParamsSchema,
  futureDateIssues,
  type PassportInput,
} from '@truffe-pet-health/shared/api/pets';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { passportStatus } from '@truffe-pet-health/shared/pets/passport';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { ConflictError, NotFoundError } from '../platform/errors.ts';
import { noContent, okValidated } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  expectedVersion,
  isTransactionCanceled,
  optionalVersion,
  readOwnerToday,
  transact,
} from './common.ts';
import { metaFailure } from './identification.ts';
import { toPassport } from './view.ts';

type Item = Record<string, unknown>;

/** The pet's passport item (Query `PASSPORT#`, Limit 1), undefined when none. */
export const getPassportItem = async (
  petId: string,
  consistent = false,
): Promise<Item | undefined> => {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':p': 'PASSPORT#' },
      Limit: 1,
      ConsistentRead: consistent,
    }),
  );
  return out.Items?.[0];
};

const view = (item: Item, today: string) => {
  const passport = toPassport(item);
  return { passport, status: passportStatus(passport, today) };
};

const passportConflict = (item: Item | undefined, today: string): never => {
  if (item === undefined) throw new NotFoundError();
  throw new ConflictError({ details: { current: view(item, today) } });
};

export const putPassport = route<{ petId: string }, undefined, PassportInput>(
  { schemas: { path: PetIdParamsSchema, body: PassportInputSchema } },
  async ({ auth, path, body, event, correlationId }) => {
    const sub = auth.sub;
    const expected = optionalVersion(event.headers ?? {});
    await loadOwnedPet(sub, path.petId, { requireActive: true });
    const { today } = await readOwnerToday(sub);
    const issues = futureDateIssues({ issueDate: body.issueDate }, today).map((i) => ({
      path: ['body', i.path],
      code: i.code,
    }));
    if (issues.length > 0) throw validationFailed(issues);

    const passportId = idFromKey(sub, 'passport', path.petId);
    const now = new Date().toISOString();
    const sets = [
      '#et = :et',
      '#owner = :sub',
      '#number = :number',
      '#current = :true',
      '#created = if_not_exists(#created, :now)',
      '#updated = :now',
    ];
    const removes: string[] = [];
    const values: Record<string, unknown> = {
      ':et': 'Passport',
      ':sub': sub,
      ':number': body.number,
      ':true': true,
      ':now': now,
      ':one': 1,
    };
    const optional: [string, unknown][] = [
      ['issueDate', body.issueDate],
      ['issuingVet', body.issuingVet],
      ['country', body.country],
      ['modelOverride', body.modelOverride],
    ];
    for (const [name, value] of optional) {
      if (value === null || value === undefined || value === '') removes.push(`#${name}`);
      else {
        sets.push(`#${name} = :${name}`);
        values[`:${name}`] = value;
      }
    }
    if (expected !== undefined) values[':v'] = expected;

    try {
      await transact([
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.passport(path.petId, passportId),
            UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''} ADD #v :one`,
            ConditionExpression:
              expected === undefined
                ? 'attribute_not_exists(PK)'
                : 'attribute_exists(PK) AND #v = :v',
            ExpressionAttributeNames: {
              '#et': 'entityType',
              '#owner': 'ownerId',
              '#number': 'number',
              '#current': 'current',
              '#created': 'createdAt',
              '#updated': 'updatedAt',
              '#v': 'version',
              ...Object.fromEntries(optional.map(([name]) => [`#${name}`, name])),
            },
            ExpressionAttributeValues: values,
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.pet(path.petId),
            UpdateExpression: 'SET #updated = :now',
            ConditionExpression: '#owner = :sub AND #status = :active',
            ExpressionAttributeNames: {
              '#updated': 'updatedAt',
              '#owner': 'ownerId',
              '#status': 'status',
            },
            ExpressionAttributeValues: { ':now': now, ':sub': sub, ':active': 'active' },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
      ]);
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const [passportReason, meta] = cancellationReasons(err);
      if (meta?.code === 'ConditionalCheckFailed') return metaFailure(sub, meta.item);
      if (passportReason?.code === 'ConditionalCheckFailed') {
        return passportConflict(passportReason.item, today);
      }
      throw err;
    }

    return okValidated(
      PassportViewSchema,
      view(
        {
          SK: `PASSPORT#${passportId}`,
          number: body.number,
          issueDate: body.issueDate,
          issuingVet: body.issuingVet,
          country: body.country,
          modelOverride: body.modelOverride,
          version: (expected ?? 0) + 1,
          updatedAt: now,
        },
        today,
      ),
      { correlationId },
    );
  },
);

export const deletePassport = route<{ petId: string }>(
  { schemas: { path: PetIdParamsSchema } },
  async ({ auth, path, event, correlationId }) => {
    const sub = auth.sub;
    const expected = expectedVersion(event.headers ?? {});
    await loadOwnedPet(sub, path.petId, { requireActive: true });
    const existing = await getPassportItem(path.petId, true);
    if (existing === undefined) throw new NotFoundError();
    const { today } = await readOwnerToday(sub);
    const now = new Date().toISOString();
    try {
      await transact([
        {
          Delete: {
            TableName: mainTableName(),
            Key: { PK: String(existing.PK), SK: String(existing.SK) },
            ConditionExpression: 'attribute_exists(PK) AND #v = :v',
            ExpressionAttributeNames: { '#v': 'version' },
            ExpressionAttributeValues: { ':v': expected },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.pet(path.petId),
            UpdateExpression: 'SET #updated = :now',
            ConditionExpression: '#owner = :sub AND #status = :active',
            ExpressionAttributeNames: {
              '#updated': 'updatedAt',
              '#owner': 'ownerId',
              '#status': 'status',
            },
            ExpressionAttributeValues: { ':now': now, ':sub': sub, ':active': 'active' },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
      ]);
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const [passportReason, meta] = cancellationReasons(err);
      if (meta?.code === 'ConditionalCheckFailed') return metaFailure(sub, meta.item);
      if (passportReason?.code === 'ConditionalCheckFailed') {
        return passportConflict(passportReason.item, today);
      }
      throw err;
    }
    return noContent({ correlationId });
  },
);
