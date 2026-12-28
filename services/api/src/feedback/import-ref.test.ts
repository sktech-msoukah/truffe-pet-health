// Import reference resolution of a report (CL-18, D11, data-model 008 AP-59) [FR-211] [NFR-009] [NFR-021].

import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError, ResourceReadOnlyError, ValidationError } from '../platform/errors.ts';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resolveImportRef, sourceOf } from './import-ref.ts';
import {
  FILE1,
  IMPORT,
  NOW,
  PROP1,
  SUB,
  fileItem,
  metaItem,
  proposalItem,
  serve,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const REF = { importId: IMPORT, proposalId: PROP1, field: 'product', allowPage: true };
const sourced = (over: Record<string, unknown> = {}) =>
  proposalItem({
    fields: {
      product: { value: 'Rabisin', status: 'found', sources: [{ fileId: FILE1, page: 2 }] },
      batch: { value: 'A1', status: 'found', sources: [] },
      date: { status: 'not_found', sources: [{ fileId: FILE1, page: 1 }] },
    },
    ...over,
  });
const resolve = (ref = REF, sub = SUB) => resolveImportRef({ sub, importRef: ref, now: NOW });

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  serve(ddb, [metaItem(), fileItem(), sourced()]);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('resolveImportRef', () => {
  it('[FR-211] finds the proposal with the 007 query (never a GetItem PROP#<proposalId>) and stores ids only', async () => {
    const out = await resolve();
    expect(out).toEqual({
      allowPage: true,
      ref: {
        importId: IMPORT,
        proposalId: PROP1,
        field: 'product',
        fileId: FILE1,
        page: 2,
        source: 'upload',
      },
    });
    const gets = ddb.commandCalls(GetCommand).map((c) => c.args[0].input.Key as { SK: string });
    expect(gets.filter((k) => k.SK.startsWith('PROP#'))).toHaveLength(0);
    const queries = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
    expect(queries.some((q) => q.ExpressionAttributeValues?.[':prefix'] === 'PROP#')).toBe(true);
    // every read is strongly consistent
    expect(queries.every((q) => q.ConsistentRead === true)).toBe(true);
  });

  it('[FR-211] the source is the first one of the field, else the first one of the proposal', () => {
    const p = sourced();
    expect(sourceOf(p, 'product')).toEqual({ fileId: FILE1, page: 2 });
    expect(sourceOf(p, 'batch')).toEqual({ fileId: FILE1, page: 2 });
    const none = proposalItem({ fields: { product: { status: 'found', sources: [] } } });
    expect(sourceOf(none, 'product')).toBeUndefined();
  });

  it('[FR-211] a vault file gives source vault and its docId', async () => {
    serve(ddb, [
      metaItem(),
      fileItem({ source: 'vault', docId: '3H4J5K6M7N8P9Q0R1S2T3V4W5X' }),
      sourced(),
    ]);
    const out = await resolve();
    expect(out.ref).toMatchObject({ source: 'vault', docId: '3H4J5K6M7N8P9Q0R1S2T3V4W5X' });
  });

  it('[NFR-009] another owner, a discarded and an expired import are all NotFound', async () => {
    await expect(resolve(REF, '0b5e1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    serve(ddb, [metaItem({ status: 'discarded' }), fileItem(), sourced()]);
    await expect(resolve()).rejects.toBeInstanceOf(NotFoundError);
    serve(ddb, [
      metaItem({ expiresAt: Math.floor(NOW.getTime() / 1000) - 5 }),
      fileItem(),
      sourced(),
    ]);
    await expect(resolve()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-211] the four statuses with proposals pass; the others are import_not_ready', async () => {
    for (const status of ['ready_for_review', 'partially_completed', 'confirming', 'confirmed']) {
      serve(ddb, [metaItem({ status }), fileItem(), sourced()]);
      await expect(resolve()).resolves.toBeDefined();
    }
    for (const status of ['draft', 'queued', 'processing', 'failed']) {
      serve(ddb, [metaItem({ status }), fileItem(), sourced()]);
      const err = await resolve().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ResourceReadOnlyError);
      expect((err as ResourceReadOnlyError).details).toEqual({ reason: 'import_not_ready' });
    }
  });

  it('[FR-211] an unknown proposal is NotFound; an unknown field is a 400 unknown_field', async () => {
    await expect(
      resolve({ ...REF, proposalId: '01JH8Z3K6Q2W9V7R5T4N3M2P9Z' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const err = await resolve({ ...REF, field: 'colour' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).details).toEqual({
      issues: [{ path: ['body', 'importRef', 'field'], code: 'unknown_field' }],
    });
  });

  it('[FR-211] a field the mapping adds (valences of a vaccination) is a known field', async () => {
    serve(ddb, [
      metaItem(),
      fileItem(),
      proposalItem({
        SK: `PROP#g1#vaccination#${PROP1}`,
        recordType: 'vaccination',
        fields: { product: { status: 'found', value: 'V', sources: [{ fileId: FILE1, page: 1 }] } },
      }),
    ]);
    await expect(resolve({ ...REF, field: 'valences' })).resolves.toBeDefined();
  });

  it('[FR-211] a proposal without any source reference, or naming a file that is gone, is NotFound', async () => {
    serve(ddb, [metaItem(), fileItem(), proposalItem()]);
    await expect(resolve()).rejects.toBeInstanceOf(NotFoundError);
    serve(ddb, [metaItem(), fileItem({ SK: 'FILE#01JH8Z3K6Q2W9V7R5T4N3M2P9Y' }), sourced()]);
    await expect(resolve()).rejects.toBeInstanceOf(NotFoundError);
  });
});
