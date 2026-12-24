// Identification routes (CL-05, CL-06) [US-020] [US-021] [FR-049] [FR-052] [NFR-034].
// PUT|DELETE /v1/pets/{petId}/identification (transaction 003-D: IDENT + META `updatedAt`, GSI1 `CHIP#` rewrite) and
// POST /v1/pets/identification-check (AP-09 + BatchGetItem of the names). Warnings never block a save.
// Logs: ids and counts only, never the number (CL-20).
import {
  BatchGetCommand,
  GetCommand,
  QueryCommand,
  type BatchGetCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import {
  IdentificationCheckRequestSchema,
  IdentificationInputSchema,
  PetIdParamsSchema,
  IdentificationSavedSchema,
  IdentificationCheckResponseSchema,
  futureDateIssues,
  type IdentificationInput,
  type PetRefSchema,
} from '@truffe-pet-health/shared/api/pets';
import {
  gsi1,
  GSI1_PREFIX,
  keys,
  normaliseIdNumber,
  pk,
} from '@truffe-pet-health/shared/model/keys';
import {
  identificationStatus,
  isIsoMicrochip,
} from '@truffe-pet-health/shared/pets/identification';
import type { z } from 'zod';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { ConflictError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { noContent, okValidated } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { validationFailed, type ValidationIssue } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  expectedVersion,
  isTransactionCanceled,
  optionalVersion,
  readOwnerToday,
  transact,
  retryBackoff,
} from './common.ts';
import { identificationWarnings, toIdentification } from './view.ts';

const BATCH_ATTEMPTS = 3;

type PetRef = z.infer<typeof PetRefSchema>;

/** Normalised number; a number that cannot be a key segment (for example with `#`) is a validation issue. */
export const normaliseOrIssue = (number: string, path: (string | number)[]): string => {
  try {
    return normaliseIdNumber(number);
  } catch {
    throw validationFailed([{ path, code: 'invalid_format' }]);
  }
};

/**
 * Other pets of the owner carrying the same normalised number (AP-09): GSI1 `CHIP#<n>#` then BatchGetItem of the
 * `META` items for the names. The edited pet, `deleting` pets and pets of another owner are excluded.
 */
export const findDuplicates = async (
  sub: string,
  normalised: string,
  excludePetId?: string,
): Promise<PetRef[]> => {
  const client = getDocClient();
  const found = await client.send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)',
      ExpressionAttributeValues: {
        ':pk': pk.user(sub),
        ':prefix': GSI1_PREFIX.identificationNumber(normalised),
      },
      Limit: 25,
    }),
  );
  const petIds = (found.Items ?? [])
    .map((item) => String(item.GSI1SK).split('#').pop() ?? '')
    .filter((id) => id !== '' && id !== excludePetId);
  const unique = [...new Set(petIds)].slice(0, 20);
  if (unique.length === 0) return [];
  const table = mainTableName();
  const responses: Record<string, unknown>[] = [];
  let pending: Record<string, unknown>[] | undefined = unique.map((id) => ({ ...keys.pet(id) }));
  for (let attempt = 1; pending !== undefined && pending.length > 0; attempt += 1) {
    const batch: BatchGetCommandOutput = await client.send(
      new BatchGetCommand({
        RequestItems: {
          [table]: {
            Keys: pending,
            ProjectionExpression: 'PK, ownerId, #n, #s',
            ExpressionAttributeNames: { '#n': 'name', '#s': 'status' },
          },
        },
      }),
    );
    responses.push(...(batch.Responses?.[table] ?? []));
    pending = batch.UnprocessedKeys?.[table]?.Keys;
    if (pending === undefined || pending.length === 0 || attempt >= BATCH_ATTEMPTS) break;
    await retryBackoff(attempt); // bounded: the warning is best effort after the last attempt
  }
  return responses
    .filter((item) => item.ownerId === sub && item.status !== 'deleting')
    .map((item) => ({ petId: String(item.PK).replace(/^PET#/, ''), name: String(item.name) }));
};

const identificationConflict = (item: Record<string, unknown> | undefined): never => {
  if (item === undefined) throw new NotFoundError();
  throw new ConflictError({ details: { current: toIdentification(item) } });
};

/** META reason of a failed transaction: gone / foreign / deleting → 404, not active → read-only. */
export const metaFailure = (sub: string, item: Record<string, unknown> | undefined): never => {
  if (item?.ownerId !== sub || item.status === 'deleting') throw new NotFoundError();
  throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
};

const dateIssues = (input: IdentificationInput, today: string): ValidationIssue[] =>
  futureDateIssues({ date: input.date }, today).map((i) => ({
    path: ['body', i.path],
    code: i.code,
  }));

export const putIdentification = route<{ petId: string }, undefined, IdentificationInput>(
  { schemas: { path: PetIdParamsSchema, body: IdentificationInputSchema } },
  async ({ auth, path, body, event, correlationId }) => {
    const sub = auth.sub;
    const expected = optionalVersion(event.headers ?? {});
    const normalised = normaliseOrIssue(body.number, ['body', 'number']);
    await loadOwnedPet(sub, path.petId, { requireActive: true });
    const { today } = await readOwnerToday(sub);
    const issues = dateIssues(body, today);
    if (issues.length > 0) throw validationFailed(issues);

    const now = new Date().toISOString();
    const isoCompliant = body.type === 'microchip' && isIsoMicrochip(body.number);
    const sets = [
      '#et = :et',
      '#owner = :sub',
      'GSI1PK = :g1pk',
      'GSI1SK = :g1sk',
      '#type = :type',
      '#number = :number',
      '#norm = :norm',
      '#iso = :iso',
      '#created = if_not_exists(#created, :now)',
      '#updated = :now',
    ];
    const removes: string[] = [];
    const optional: [string, unknown][] = [
      ['date', body.date],
      ['location', body.location],
      ['legible', body.type === 'tattoo' ? body.legible : undefined],
    ];
    const values: Record<string, unknown> = {
      ':et': 'PetIdentification',
      ':sub': sub,
      ':g1pk': gsi1.identificationNumber(sub, normalised, path.petId).GSI1PK,
      ':g1sk': gsi1.identificationNumber(sub, normalised, path.petId).GSI1SK,
      ':type': body.type,
      ':number': body.number,
      ':norm': normalised,
      ':iso': isoCompliant,
      ':now': now,
      ':one': 1,
    };
    for (const [name, value] of optional) {
      if (value === null || value === undefined || value === '') removes.push(`#${name}`);
      else {
        sets.push(`#${name} = :${name}`);
        values[`:${name}`] = value;
      }
    }
    const names: Record<string, string> = {
      '#et': 'entityType',
      '#owner': 'ownerId',
      '#type': 'type',
      '#number': 'number',
      '#norm': 'normalisedNumber',
      '#iso': 'isoCompliant',
      '#created': 'createdAt',
      '#updated': 'updatedAt',
      '#v': 'version',
      ...Object.fromEntries(optional.map(([name]) => [`#${name}`, name])),
    };
    if (expected !== undefined) values[':v'] = expected;

    try {
      await transact([
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.petIdentification(path.petId),
            UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''} ADD #v :one`,
            ConditionExpression:
              expected === undefined
                ? 'attribute_not_exists(PK)'
                : 'attribute_exists(PK) AND #v = :v',
            ExpressionAttributeNames: names,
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
      const [ident, meta] = cancellationReasons(err);
      if (meta?.code === 'ConditionalCheckFailed') return metaFailure(sub, meta.item);
      if (ident?.code === 'ConditionalCheckFailed') return identificationConflict(ident.item);
      throw err;
    }

    const identification = toIdentification({
      type: body.type,
      number: body.number,
      date: body.date,
      location: body.location,
      legible: body.type === 'tattoo' ? body.legible : undefined,
      normalisedNumber: normalised,
      version: (expected ?? 0) + 1,
      updatedAt: now,
    });
    const duplicates = await findDuplicates(sub, normalised, path.petId);
    return okValidated(
      IdentificationSavedSchema,
      {
        identification,
        status: identificationStatus(identification),
        warnings: identificationWarnings(identification, duplicates),
      },
      { correlationId },
    );
  },
);

export const deleteIdentification = route<{ petId: string }>(
  { schemas: { path: PetIdParamsSchema } },
  async ({ auth, path, event, correlationId }) => {
    const sub = auth.sub;
    const expected = expectedVersion(event.headers ?? {});
    await loadOwnedPet(sub, path.petId, { requireActive: true });
    const now = new Date().toISOString();
    try {
      await transact([
        {
          Delete: {
            TableName: mainTableName(),
            Key: keys.petIdentification(path.petId),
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
      const [ident, meta] = cancellationReasons(err);
      if (meta?.code === 'ConditionalCheckFailed') return metaFailure(sub, meta.item);
      if (ident?.code === 'ConditionalCheckFailed') return identificationConflict(ident.item);
      throw err;
    }
    return noContent({ correlationId });
  },
);

export const checkIdentification = route<
  undefined,
  undefined,
  z.infer<typeof IdentificationCheckRequestSchema>
>(
  { schemas: { body: IdentificationCheckRequestSchema } },
  async ({ auth, body, correlationId }) => {
    const normalised = normaliseOrIssue(body.number, ['body', 'number']);
    const duplicates = await findDuplicates(auth.sub, normalised, body.excludePetId);
    return okValidated(
      IdentificationCheckResponseSchema,
      {
        normalised,
        isoCompliant: body.type === 'microchip' && isIsoMicrochip(body.number),
        duplicates,
      },
      { correlationId },
    );
  },
);

/** Reads the identification item of a pet (GetItem), undefined when absent. */
export const getIdentificationItem = async (
  petId: string,
  consistent = false,
): Promise<Record<string, unknown> | undefined> => {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.petIdentification(petId),
      ConsistentRead: consistent,
    }),
  );
  return out.Item;
};
