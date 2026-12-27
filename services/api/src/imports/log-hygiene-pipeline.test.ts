// Log hygiene of the worker, the doc-processor imports branch and the originals branch, and of confirm [R-16] [NFR-012]
// [FR-129]: no extracted value, file name, pet name, chip number, owner string or S3 key with a name in any log line.
// Complements `log-hygiene.test.ts` (routes). Real code over the in-memory table; the extractor is the fake one.

import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OWNER_STRINGS } from '../../../../tests/fixtures/imports/owner-strings.ts';
import { captureLogs, type LogCapture } from '../platform/middleware/log-capture.test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import * as W from './scenarios/world.ts';

vi.setConfig({ testTimeout: 60_000 });
const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: W.World;
let logs: LogCapture;

beforeEach(() => {
  world = W.createWorld(ddb, s3);
  W.seedBasics(world);
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
  W.disposeWorld();
  expectAllCommandsSafe(ddb);
});

const FILES: W.FixtureName[] = [
  'passport-legacy-identification.png',
  'passport-legacy-rabies.png',
  'owner-page.png',
];
const FORBIDDEN = [
  ...FILES.map((f) => f.replace(/\.png$/, '')), // file names (the fixture names stand for the user's file names)
  'Mimosa',
  'Rex', // pet names (extracted and registered)
  '250269800000678', // chip number
  'Vaxirab',
  'Demolab',
  'DEMO-RB-0001',
  'Dr. Demo',
  'Beagle', // extracted values
  'uploads/',
  `imports/${W.SUB}`,
  `vault/${W.SUB}`,
  'X-Amz',
  'Signature',
  'AWSAccessKeyId', // S3 keys and presigned data
  ...OWNER_STRINGS,
];
const expectClean = (): void => {
  const raw = logs.raw();
  for (const s of FORBIDDEN) expect(raw, `a log line contains "${s}"`).not.toContain(s);
};

describe('[R-16] pipeline logs carry ids, statuses and counts only', () => {
  it('[R-16] preparation, worker, review, confirm and originals job: no value, name, key or owner string is logged', async () => {
    const created = await W.importToReview(world, FILES, { target: { kind: 'new_pet' } });
    await W.acceptAll(created.importId);
    await W.confirmUntilDone(created.importId);
    await W.runOriginals(created.importId);
    const lines = logs.lines();
    expect(lines.length).toBeGreaterThan(5);
    expectClean();
    // the stages are visible by their events
    const text = JSON.stringify(lines);
    expect(text).toContain('ImportOriginalsDone');
  });

  it('[R-16] failure paths (infected file, undecodable file, extractor outage, failed originals invoke) log no name or value', async () => {
    const created = await W.createImport(FILES.map(W.fixtureFile));
    const v = FILES.map((_, i) =>
      W.uploadFile(
        world,
        W.SUB,
        created,
        i,
        i === 1 ? Buffer.from('not an image '.repeat(20)) : undefined,
      ),
    );
    await W.deliverScan(
      W.scanEvent(
        W.SUB,
        created.importId,
        created.fileIds[0]!,
        v[0],
        'infected',
        'Win.Test.EICAR_HDB-1',
      ),
    );
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[1]!, v[1]));
    await W.deliverScan(W.scanEvent(W.SUB, created.importId, created.fileIds[2]!, v[2]));
    await W.submit(created.importId);
    await W.runWorker(world, undefined, { extractor: W.fakeExtractor() });
    const second = await W.importToReview(world, ['always-unavailable.png']);
    void second;
    const third = await W.importToReview(world, [
      'passport-legacy-rabies.png',
      'passport-legacy-identification.png',
    ]);
    await W.acceptAll(third.importId);
    world.failOriginalsInvoke = { times: 1 };
    await W.confirmUntilDone(third.importId);
    await W.confirmUntilDone(third.importId); // the replay re-invokes the pending job
    expect(logs.raw()).toContain('ImportOriginalsInvokeFailed');
    expectClean();
  });

  it('[R-16] a thrown storage error is logged without the S3 key or the item content', async () => {
    const created = await W.createImport([W.fixtureFile('passport-legacy-rabies.png')]);
    await W.uploadAndScan(world, created);
    await W.submit(created.importId);
    world.before(
      (c) => W.putsPage(c),
      () => {
        throw W.crashError();
      },
    );
    await expect(W.runWorker(world, undefined, { extractor: W.fakeExtractor() })).rejects.toThrow();
    expectClean();
  });
});
