// Depth suite T031, privacy part [US-044] [FR-129] [FR-133] [NFR-012] [SC-007-005] [SC-007-006]: no owner string in any
// stored PAGE#/PROP# item (committed owner page and a misbehaving extractor), nothing outside the import partition and
// its counters changes before confirm. Real code over the in-memory table; the extractor is the fake one (no Bedrock).
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-base-to-string -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_EMAIL,
  OWNER_PHONE,
  OWNER_STRINGS,
} from '../../../../../tests/fixtures/imports/owner-strings.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { FakePageExtractor } from '../ai/fake.ts';
import * as W from './world.ts';

vi.setConfig({ testTimeout: 60_000 });
const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: W.World;

beforeEach(() => {
  world = W.createWorld(ddb, s3);
  W.seedBasics(world);
});
afterEach(() => {
  W.disposeWorld();
  expectAllCommandsSafe(ddb);
});

/** Every stored item of the partition of an import, as one string per item. */
const stored = (importId: string, prefix: string): string[] =>
  W.importItems(world, importId, prefix).map((i) => JSON.stringify(i));
const expectNoOwnerString = (items: string[]): void => {
  for (const item of items) for (const s of OWNER_STRINGS) expect(item).not.toContain(s);
};

describe('[SC-007-005] no owner string is stored', () => {
  it('[SC-007-005] [FR-129] the committed owner page: no PAGE# item, no PROP# item, no proposal at all', async () => {
    const created = await W.importToReview(world, ['owner-page.png']);
    expect(W.proposals(world, created.importId)).toHaveLength(0);
    expectNoOwnerString(stored(created.importId, 'PAGE#'));
    expectNoOwnerString(stored(created.importId, 'PROP#'));
    expectNoOwnerString(stored(created.importId, ''));
    const page = W.pageResults(world, created.importId)[0]!;
    expect(page.items ?? []).toEqual([]);
  });

  it('[SC-007-005] [FR-129] an extractor that leaks the owner into an owner section or an email/phone field stores none of it', async () => {
    const sha = W.fixtureFile('owner-page.png').sha256;
    const leaky = {
      [sha]: {
        file: 'owner-page.png',
        pages: [
          {
            page: 1,
            extraction: {
              docType: 'eu_passport_legacy',
              section: 'owner',
              items: [
                {
                  kind: 'rabies_vaccination',
                  fields: {
                    vetName: { status: 'found', value: OWNER_EMAIL, confidence: 'high' },
                    clinic: { status: 'found', value: OWNER_PHONE, confidence: 'high' },
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const created = await W.importToReview(world, ['owner-page.png'], {
      extractor: new FakePageExtractor(leaky),
    });
    expect(W.proposals(world, created.importId)).toHaveLength(0);
    expectNoOwnerString(stored(created.importId, ''));

    // the same leak in a vaccination section: email and phone looking values are cleared to not_found
    const sectioned = JSON.parse(JSON.stringify(leaky));
    sectioned[sha].pages[0].extraction.section = 'rabies_vaccination';
    const second = await W.importToReview(world, ['owner-page.png'], {
      extractor: new FakePageExtractor(sectioned as never),
    });
    expectNoOwnerString(stored(second.importId, 'PAGE#'));
    expectNoOwnerString(stored(second.importId, 'PROP#'));
    expect(['done', 'failed']).toContain(W.pageResults(world, second.importId)[0]!.outcome); // an invalid page is a failed page, never stored raw
  });

  it('[SC-007-005] no owner string anywhere in the import partition or the review the API returns, for a full flow', async () => {
    const created = await W.importToReview(world, ['owner-page.png', 'passport-legacy-rabies.png']);
    await W.acceptAll(created.importId);
    await W.confirmUntilDone(created.importId);
    expectNoOwnerString(stored(created.importId, ''));
    expectNoOwnerString([
      JSON.stringify(await W.reviewOf(created.importId)),
      JSON.stringify(await W.getView(created.importId)),
    ]);
    expectNoOwnerString(world.table.all('REC#').map((r) => JSON.stringify(r)));
  });
});

describe('[SC-007-006] nothing is written outside the import before confirm', () => {
  const COUNTER_OR_SIGNAL = ['AiQuotaUsage', 'Notification', 'RateLimit', 'UserCounters'];

  it('[SC-007-006] create -> upload -> scan -> submit -> worker -> review -> accept changes only the import partition, quota counters, notifications and rate limits', async () => {
    const before = W.snapshotOutsideImports(world);
    const created = await W.importToReview(world, [
      'passport-legacy-rabies.png',
      'stamped-batch.png',
    ]);
    await W.acceptAll(created.importId);
    await W.reviewOf(created.importId);
    const after = W.snapshotOutsideImports(world);
    const changed = Object.keys(after).filter((k) => before[k] !== after[k]);
    const unexpected = changed.filter((k) => {
      const row = JSON.parse(after[k]!) as Record<string, unknown>;
      return !COUNTER_OR_SIGNAL.some(
        (t) => String(row.entityType ?? '').includes(t) || k.includes(t.toUpperCase()),
      );
    });
    expect(unexpected).toEqual([]);
    for (const k of Object.keys(before)) expect(after[k]).toBeDefined(); // nothing deleted either
    expect(world.table.all('REC#')).toHaveLength(0);
    expect(world.table.all('DOC#', `USER#${W.SUB}`)).toHaveLength(0);
    // the pet and the profile are byte-identical
    for (const k of Object.keys(before).filter((x) => x.includes('PET#') || x.includes('PROFILE')))
      expect(after[k]).toBe(before[k]);
  });

  it('[SC-007-006] a discarded or failed import leaves the pet, the vault and the records untouched', async () => {
    const before = W.snapshotOutsideImports(world);
    const created = await W.importToReview(world, ['always-unavailable.png']);
    const view = await W.getView(created.importId);
    await W.api('DELETE', `/v1/imports/${created.importId}`, { headers: W.ifMatch(view.version) });
    const after = W.snapshotOutsideImports(world);
    for (const k of Object.keys(before))
      if (k.includes('PET#') || k.includes('PROFILE')) expect(after[k]).toBe(before[k]);
    expect(world.table.all('REC#')).toHaveLength(0);
  });
});
