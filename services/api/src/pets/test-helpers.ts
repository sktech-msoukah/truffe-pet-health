// Shared fixtures of the pet route tests.
import { marshall } from '@aws-sdk/util-dynamodb';

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const OTHER_SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
export const PET_ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const PET_ID_2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';

export const petMeta = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  PK: `PET#${PET_ID}`,
  SK: 'META',
  entityType: 'Pet',
  GSI1PK: `USER#${SUB}`,
  GSI1SK: `PET#active#${PET_ID}`,
  ownerId: SUB,
  status: 'active',
  name: 'Rex',
  species: 'dog',
  frenchCategory: 'cat2',
  weightCount: 0,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  version: 3,
  ...over,
});

/** Wire-format (AttributeValue) item as found in `CancellationReasons[].Item`. */
export const wire = (item: Record<string, unknown>): Record<string, unknown> => marshall(item);

export const conditionFailedError = (item?: Record<string, unknown>): Error =>
  Object.assign(new Error('c'), {
    name: 'ConditionalCheckFailedException',
    ...(item === undefined ? {} : { Item: wire(item) }),
  });

export const canceled = (reasons: { code: string; item?: Record<string, unknown> }[]): Error =>
  Object.assign(new Error('t'), {
    name: 'TransactionCanceledException',
    CancellationReasons: reasons.map((r) => ({
      Code: r.code,
      ...(r.item === undefined ? {} : { Item: wire(r.item) }),
    })),
  });
