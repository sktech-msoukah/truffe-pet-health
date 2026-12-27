// Depth suite T031, confirm part [US-046] [US-047] [US-048] [FR-134] [FR-137] [FR-141] [FR-142] [FR-143] [FR-214] [NFR-034]:
// double, concurrent and interrupted confirms save each record once (deterministic ids `imp-<importId>-<proposalId>`),
// the originals job and its replay, a failed originals invoke, duplicates (skip, merge), a vault source, a new pet.
// Real code over the in-memory table and bucket of `world.ts`; the extractor is the fake one (no Bedrock).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { documentS3Keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 90_000 });
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { setConfirmBudgetMs } from '../confirm/index.ts';
import * as W from './world.ts';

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

const TWO: W.FixtureName[] = ['passport-legacy-rabies.png', 'stamped-batch.png'];
const records = (): W.Row[] =>
  world.table.all('REC#').sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
const documents = (): W.Row[] => world.table.all('DOC#', `USER#${W.SUB}`);

/** An import in review with every proposal accepted. */
async function accepted(
  names: readonly W.FixtureName[] = TWO,
  opts: { target?: W.ImportTarget; key?: string } = {},
): Promise<W.CreatedImport> {
  const created = await W.importToReview(world, names, opts);
  const res = await W.acceptAll(created.importId);
  expect(res.statusCode).toBe(200);
  return created;
}

describe('[FR-137] a confirm saves each record once', () => {
  it('[US-047] [FR-143] confirm creates the records with their deterministic ids, origin, reminder proposals and one originals invoke', async () => {
    const created = await accepted();
    const proposalIds = W.proposals(world, created.importId).map((p) =>
      String(p.SK).split('#').at(-1),
    );
    expect(proposalIds).toHaveLength(2);
    const res = await W.confirmUntilDone(created.importId);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      status: 'confirmed',
      createdRecords: 2,
      mergedRecords: 0,
      skippedDuplicates: 0,
      originals: 'kept',
    });

    expect(records()).toHaveLength(2);
    for (const r of records()) {
      expect(r).toMatchObject({
        origin: 'ai-import',
        importId: created.importId,
        confirmedBy: W.SUB,
      });
      expect(proposalIds).toContain(r.proposalId);
      expect(r.PK).toBe(`PET#${W.PET}`);
    }
    const m = W.meta(world, created.importId)!;
    expect(m).toMatchObject({ status: 'confirmed', originalsJob: { status: 'pending' } });
    expect(m.expiresAt).toBeUndefined(); // META stays as history
    expect(
      W.importItems(world, created.importId, 'FILE#').every((f) => typeof f.expiresAt === 'number'),
    ).toBe(true);
    expect(world.originalsInvocations).toEqual([
      { kind: 'import-originals', sub: W.SUB, importId: created.importId },
    ]);
    expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
    expect(W.reminderProposals(world, created.importId).length).toBe(res.body.reminderProposals);
  });

  it('[FR-137] a second sequential confirm answers 200 with the same counts and writes nothing', async () => {
    const created = await accepted();
    const first = await W.confirmUntilDone(created.importId);
    const snapshot = JSON.stringify([...world.table.rows.entries()]);
    const second = await W.confirmUntilDone(created.importId);
    expect(second.statusCode).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(JSON.stringify([...world.table.rows.entries()])).toBe(snapshot);
    expect(world.originalsInvocations).toHaveLength(2); // PB-007-01 fix: the replay re-invokes while the job is pending (idempotent)
    expect(records()).toHaveLength(2);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    '[FR-137] three concurrent confirms (interleaving seed %i): each record is saved once, the import is confirmed once',
    async (seed) => {
      const created = await accepted([
        'passport-legacy-rabies.png',
        'stamped-batch.png',
        'rabies-no-valid-until.png',
      ]);
      world.jitter(seed);
      const posts = await Promise.all(
        [0, 1, 2].map(() =>
          W.api('POST', `/v1/imports/${created.importId}/confirm`, {
            body: { disc3: true },
            headers: W.idem(),
          }),
        ),
      );
      world.jitter(undefined);
      for (const p of posts) expect([200, 202, 409, 503]).toContain(p.statusCode);
      const final = await W.confirmUntilDone(created.importId);
      expect(final.statusCode).toBe(200);
      const recs = records();
      const n = W.proposals(world, created.importId).length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(recs).toHaveLength(n);
      expect(new Set(recs.map((r) => r.proposalId)).size).toBe(n);
      expect(new Set(recs.map((r) => r.SK)).size).toBe(n);
      expect(W.meta(world, created.importId)!.status).toBe('confirmed');
      expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
      expect(world.originalsInvocations.length).toBeGreaterThanOrEqual(1);
    },
  );

  it('[FR-137] interrupted confirm: a 7 s budget of 0 does one unit per request (202) and the posts converge on one record each', async () => {
    const created = await accepted([
      'passport-legacy-rabies.png',
      'stamped-batch.png',
      'rabies-no-valid-until.png',
    ]);
    setConfirmBudgetMs(-1);
    const seen: number[] = [];
    let last!: W.ApiResult;
    for (let i = 0; i < 10; i += 1) {
      last = await W.api('POST', `/v1/imports/${created.importId}/confirm`, {
        body: { disc3: true },
        headers: W.idem(),
      });
      seen.push(last.statusCode);
      if (last.statusCode === 200) break;
      expect(last.body).toMatchObject({
        status: 'confirming',
        progress: { total: expect.any(Number) },
      });
      expect(last.headers['retry-after']).toBe('1');
    }
    expect(seen.slice(0, -1).every((s) => s === 202)).toBe(true);
    expect(seen.at(-1)).toBe(200);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(records()).toHaveLength(W.proposals(world, created.importId).length);
    expect(W.meta(world, created.importId)!.status).toBe('confirmed');
  });

  describe('[FR-137] a crash at any write of the confirm', () => {
    // Every mutating command of the confirm, before and after its effect: re-posting converges on the same records.
    const crashPoints = Array.from({ length: 16 }, (_, i) => i + 1);
    it.each(crashPoints.flatMap((n) => [[n, 'before'] as const, [n, 'after'] as const]))(
      '[FR-137] mutation %i, crash %s its effect',
      async (n, when) => {
        const created = await accepted();
        world.crashAt(n, when);
        const first = await W.api('POST', `/v1/imports/${created.importId}/confirm`, {
          body: { disc3: true },
          headers: W.idem(),
        });
        world.resetCounts();
        const final = await W.confirmUntilDone(created.importId);
        expect(final.statusCode).toBe(200);
        const recs = records();
        expect(recs).toHaveLength(2);
        expect(new Set(recs.map((r) => r.proposalId)).size).toBe(2);
        expect(W.meta(world, created.importId)!.status).toBe('confirmed');
        expect(W.quotaOf(world)).toMatchObject({ importsCounted: 1, importsCommitted: 1 });
        // a crash after the last writes still ends with one originals job requested or none lost to a 5xx
        expect(
          first.statusCode === 200 ||
            first.statusCode >= 500 ||
            first.statusCode === 202 ||
            first.statusCode === 409,
        ).toBe(true);
      },
    );
  });

  it.each([5, 17, 41])(
    '[NFR-029] seed %i: review and confirm under a 30 %% throttled table save each record once',
    async (seed) => {
      const created = await W.importToReview(world, [
        'passport-legacy-rabies.png',
        'stamped-batch.png',
        'rabies-no-valid-until.png',
      ]);
      world.throttle(0.3, seed);
      const acc = await W.acceptAll(created.importId).catch(() => undefined);
      void acc;
      let guard = 0;
      while (
        W.proposals(world, created.importId).some((p) => p.decision !== 'accepted') &&
        guard < 8
      ) {
        guard += 1;
        await W.acceptAll(created.importId).catch(() => undefined);
      }
      const final = await W.confirmUntilDone(created.importId, { max: 80 });
      world.throttle(0);
      expect(world.throttled()).toBeGreaterThan(0);
      expect(final.statusCode).toBe(200);
      const n = W.proposals(world, created.importId).length;
      expect(records()).toHaveLength(n);
      expect(new Set(records().map((r) => r.proposalId)).size).toBe(n);
      expect(W.meta(world, created.importId)!.status).toBe('confirmed');
    },
  );
});

describe('[FR-134] originals job (CL-27, D14)', () => {
  it('[FR-134] the job stores each kept original in the vault, links it to its records and deletes the imports/ objects', async () => {
    const created = await accepted();
    await W.confirmUntilDone(created.importId);
    expect(await W.runOriginals(created.importId)).toEqual({ outcome: 'originals_done' });
    const docs = documents();
    expect(docs).toHaveLength(2);
    for (const fileId of created.fileIds) {
      const docId = idFromKey(W.SUB, 'document', `imp-${created.importId}-${fileId}`);
      expect(docs.map((d) => d.docId)).toContain(docId);
      expect(world.s3.objects.get(documentS3Keys.original(W.SUB, docId))?.tagging).toBe(
        'scan-status=clean',
      );
    }
    expect(world.s3.keys('imports/')).toEqual([]);
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'done' });
    const sourceIds = records().map((r) => r.sourceDocumentId);
    expect(sourceIds.every((id) => docs.some((d) => d.docId === id))).toBe(true);
  });

  it('[FR-134] a replay (sequential, concurrent and after a crash) creates each document and link once', async () => {
    const created = await accepted();
    await W.confirmUntilDone(created.importId);
    world.crashAt(7, 'after');
    await expect(W.runOriginals(created.importId)).rejects.toThrow();
    world.resetCounts();
    const [a, b] = await Promise.all([
      W.runOriginals(created.importId).catch((e: Error) => e),
      W.runOriginals(created.importId).catch((e: Error) => e),
    ]);
    expect([a, b].some((r) => !(r instanceof Error))).toBe(true);
    const third = await W.runOriginals(created.importId);
    expect(['originals_duplicate', 'originals_done']).toContain((third as any).outcome);
    expect(documents()).toHaveLength(2);
    const links = world.table.all('LINK#').concat(world.table.all('PDOC#', `PET#${W.PET}`));
    expect(new Set(links.map((l) => `${String(l.PK)}|${String(l.SK)}`)).size).toBe(links.length);
    const counters = world.table.get(`USER#${W.SUB}`, 'COUNTERS')!;
    expect(counters.documents).toBe(2); // counted once per document, whatever the replays
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'done' });
    expect(await W.runOriginals(created.importId)).toEqual({ outcome: 'originals_duplicate' });
  });

  it('[FR-134] keepOriginals false: no vault document is created, the imports/ objects are deleted, records have no source document', async () => {
    const created = await accepted();
    const res = await W.confirmUntilDone(created.importId, { keepOriginals: false });
    expect(res.body).toMatchObject({ originals: 'deleted' });
    await W.runOriginals(created.importId);
    expect(documents()).toHaveLength(0);
    expect(world.s3.keys('imports/')).toEqual([]);
    expect(records().every((r) => r.sourceDocumentId === undefined)).toBe(true);
  });

  it('[FR-134] a vault source is linked to its records, never copied or deleted', async () => {
    const docId = '01JDX5K8Q2N3V4W5X6Y7Z8A9BE';
    W.seedVaultDoc(world, docId, 1);
    const fixtures = {
      '': {
        file: 'vault',
        pages: [
          {
            page: 1,
            extraction: {
              docType: 'eu_passport_legacy',
              section: 'rabies_vaccination',
              items: [
                {
                  kind: 'rabies_vaccination',
                  fields: {
                    product: { status: 'found', value: 'Demovac', confidence: 'high' },
                    date: { status: 'found', value: '12.06.2025', confidence: 'high' },
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const created = await W.createImport(
      [],
      { kind: 'pet', petId: W.PET },
      { vaultDocIds: [docId] },
    );
    await W.submit(created.importId);
    await W.runWorker(world, undefined, {
      extractor: new (await import('../ai/fake.ts')).FakePageExtractor(fixtures),
    });
    expect((await W.acceptAll(created.importId)).statusCode).toBe(200);
    expect((await W.confirmUntilDone(created.importId)).body).toMatchObject({
      createdRecords: 1,
      originals: 'none',
    });
    expect(records()[0]).toMatchObject({ sourceDocumentId: docId });
    await W.runOriginals(created.importId);
    expect(documents().map((d) => d.docId)).toEqual([docId]);
    expect(world.s3.objects.has(documentS3Keys.page(W.SUB, docId, 1))).toBe(true);
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'done' });
    expect(world.table.all('LINK#').length + world.table.all('PDOC#').length).toBeGreaterThan(0);
  });
});

describe('[FR-134] the originals invoke fails after confirm (R-17: logged, confirm not failed)', () => {
  async function confirmedWithFailedInvoke(): Promise<W.CreatedImport> {
    const created = await accepted();
    world.failOriginalsInvoke = { times: 1 };
    const res = await W.confirmUntilDone(created.importId);
    expect(res.statusCode).toBe(200);
    return created;
  }

  it('[FR-134] the import is confirmed with originalsJob pending, the records exist, no document was created', async () => {
    const created = await confirmedWithFailedInvoke();
    expect(W.meta(world, created.importId)).toMatchObject({
      status: 'confirmed',
      originalsJob: { status: 'pending' },
    });
    expect(world.originalsInvocations).toEqual([]);
    expect(records()).toHaveLength(2);
    expect(documents()).toHaveLength(0);
    // the kept originals are still in imports/ (30-day lifecycle) and the records point at documents that do not exist yet
    expect(world.s3.keys('imports/').length).toBeGreaterThan(0);
    expect(records().every((r) => typeof r.sourceDocumentId === 'string')).toBe(true);
  });

  it('[FR-134] retry and discard stay refused on a confirmed import, and a GET does not invoke the job', async () => {
    const created = await confirmedWithFailedInvoke();
    expect(
      (await W.apiRetrying('POST', `/v1/imports/${created.importId}/retry`, { headers: W.idem() }))
        .statusCode,
    ).toBe(409);
    const view = await W.getView(created.importId);
    expect(
      (
        await W.api('DELETE', `/v1/imports/${created.importId}`, {
          headers: W.ifMatch(view.version),
        })
      ).statusCode,
    ).toBe(409);
    await W.api('GET', `/v1/imports/${created.importId}`);
    expect(world.originalsInvocations).toEqual([]);
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'pending' });
  });

  it('[FR-134] the documented operator recovery (re-invoking the originals job with the same payload) completes the job', async () => {
    const created = await confirmedWithFailedInvoke();
    expect(await W.runOriginals(created.importId)).toEqual({ outcome: 'originals_done' });
    expect(documents()).toHaveLength(2);
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'done' });
    expect(world.s3.keys('imports/')).toEqual([]);
  });

  // PB-007-01 (fixed in source): a confirm replay on a confirmed import whose originalsJob is pending re-invokes the job.
  it('[FR-134] PB-007-01: a confirm replay re-invokes the pending originals job, then the job completes and every sourceDocumentId resolves', async () => {
    const created = await confirmedWithFailedInvoke();
    expect(world.originalsInvocations).toEqual([]);
    const replay = await W.confirmUntilDone(created.importId);
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toMatchObject({ status: 'confirmed', createdRecords: 2 });
    expect(world.originalsInvocations).toEqual([
      { kind: 'import-originals', sub: W.SUB, importId: created.importId },
    ]);
    expect(await W.runOriginals(created.importId)).toEqual({ outcome: 'originals_done' });
    expect(W.meta(world, created.importId)!.originalsJob).toMatchObject({ status: 'done' });
    const docs = documents();
    for (const r of records()) expect(docs.map((d) => d.docId)).toContain(r.sourceDocumentId);
    // once done, a further replay invokes nothing
    world.originalsInvocations.length = 0;
    expect((await W.confirmUntilDone(created.importId)).statusCode).toBe(200);
    expect(world.originalsInvocations).toEqual([]);
  });
});

describe('[US-048] duplicates and new pets (FR-141, FR-142)', () => {
  it('[US-048] [FR-141] the same document imported again: the proposal is a duplicate and is skipped by default', async () => {
    const first = await accepted(['passport-legacy-rabies.png']);
    await W.confirmUntilDone(first.importId);
    expect(records()).toHaveLength(1);
    const second = await W.importToReview(world, ['passport-legacy-rabies.png']);
    const props = W.proposals(world, second.importId);
    expect(props).toHaveLength(1);
    expect(props[0]!.duplicateOf).toBeDefined();
    expect(props[0]!.duplicateAction).toBe('skip');
    expect((await W.acceptAll(second.importId)).statusCode).toBe(200);
    const res = await W.confirmUntilDone(second.importId);
    expect(res.body).toMatchObject({ createdRecords: 0, skippedDuplicates: 1, mergedRecords: 0 });
    expect(records()).toHaveLength(1);
  });

  it('[US-048] [FR-141] merge: the record is completed in place (one record) and the merge is idempotent', async () => {
    const first = await accepted(['passport-legacy-rabies.png']);
    await W.confirmUntilDone(first.importId);
    const second = await W.importToReview(world, ['passport-legacy-rabies.png']);
    const review = await W.reviewOf(second.importId);
    const p = review.proposals[0];
    const patch = await W.api(
      'PATCH',
      `/v1/imports/${second.importId}/proposals/${String(p.proposalId)}`,
      {
        body: {
          duplicateAction: 'merge',
          acknowledge: Object.entries(p.fields as Record<string, any>)
            .filter(([, f]) => f.requiresAck === true)
            .map(([k]) => k),
        },
        headers: W.ifMatch(Number(p.version)),
      },
    );
    expect(patch.statusCode).toBe(200);
    expect((await W.acceptAll(second.importId)).statusCode).toBe(200);
    const res = await W.confirmUntilDone(second.importId);
    expect(res.body).toMatchObject({ createdRecords: 0, mergedRecords: 1 });
    expect(records()).toHaveLength(1);
    expect((await W.confirmUntilDone(second.importId)).body).toEqual(res.body);
    expect(records()).toHaveLength(1);
  });

  it('[US-048] [FR-142] a new pet is created once whatever the number of confirms, and its records are saved on it', async () => {
    const created = await W.importToReview(
      world,
      ['passport-legacy-identification.png', 'passport-legacy-rabies.png'],
      { target: { kind: 'new_pet' } },
    );
    const review = await W.reviewOf(created.importId);
    expect(review.import.groups).toHaveLength(1);
    const acc = await W.acceptAll(created.importId);
    expect(acc.statusCode).toBe(200);
    const [a, b] = await Promise.all([
      W.api('POST', `/v1/imports/${created.importId}/confirm`, {
        body: { disc3: true },
        headers: W.idem(),
      }),
      W.api('POST', `/v1/imports/${created.importId}/confirm`, {
        body: { disc3: true },
        headers: W.idem(),
      }),
    ]);
    expect([a.statusCode, b.statusCode].every((s) => [200, 202, 409, 503].includes(s))).toBe(true);
    const final = await W.confirmUntilDone(created.importId);
    expect(final.statusCode).toBe(200);
    const petIds = final.body.createdPetIds as string[];
    expect(petIds).toHaveLength(1);
    const pets = world.table
      .all('META')
      .filter((r) => r.entityType === 'Pet' && r.ownerId === W.SUB);
    expect(pets.map((p) => String(p.PK))).toContain(`PET#${petIds[0]}`);
    expect(pets).toHaveLength(2); // Rex + the new pet
    expect(records().filter((r) => r.PK === `PET#${petIds[0]}`)).toHaveLength(1);
    expect(records().filter((r) => r.PK === `PET#${W.PET}`)).toHaveLength(0);
  });
});
