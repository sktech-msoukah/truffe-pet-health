import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { GetObjectCommand, ListObjectsV2Command, NoSuchKey, S3Client } from '@aws-sdk/client-s3';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadAtomic, isNotFound, listPrefix, safeJson } from './s3-files.ts';

const s3Mock = mockClient(S3Client);
let dir: string;

beforeEach(async () => {
  s3Mock.reset();
  dir = await mkdtemp(path.join(tmpdir(), 'truffe-av-s3files-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('[PLT-05] [PFR-010] av-scanner S3 file helpers (CR-13)', () => {
  it('[PFR-010] isNotFound recognises NoSuchKey, NotFound and HTTP 404 only', () => {
    expect(isNotFound(new NoSuchKey({ message: 'x', $metadata: {} }))).toBe(true);
    expect(isNotFound({ name: 'NotFound' })).toBe(true);
    expect(isNotFound({ $metadata: { httpStatusCode: 404 } })).toBe(true);
    expect(isNotFound({ name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })).toBe(false);
    expect(isNotFound(undefined)).toBe(false);
  });

  it('[PFR-010] safeJson returns undefined for invalid JSON', () => {
    expect(safeJson('{"a":1}')).toEqual({ a: 1 });
    expect(safeJson('{nope')).toBeUndefined();
  });

  it('[PFR-010] downloadAtomic writes the file and leaves no .part', async () => {
    s3Mock.on(GetObjectCommand).callsFake(() => ({
      Body: sdkStreamMixin(Readable.from([Buffer.from('content')])),
    }));
    const file = path.join(dir, 'daily.cld');
    await downloadAtomic(new S3Client({ region: 'eu-west-1' }), 'b', 'db/daily.cld', file);
    expect(await readFile(file, 'utf8')).toBe('content');
    expect(await readdir(dir)).toEqual(['daily.cld']);
  });

  it('[PFR-010] downloadAtomic removes the .part file when the stream fails', async () => {
    s3Mock.on(GetObjectCommand).callsFake(() => ({
      Body: sdkStreamMixin(
        new Readable({
          read() {
            this.destroy(new Error('boom'));
          },
        }),
      ),
    }));
    await expect(
      downloadAtomic(
        new S3Client({ region: 'eu-west-1' }),
        'b',
        'db/x.cvd',
        path.join(dir, 'x.cvd'),
      ),
    ).rejects.toThrow('boom');
    expect(await readdir(dir)).toEqual([]);
  });

  it('[PFR-010] listPrefix follows pages and filters by pattern', async () => {
    s3Mock
      .on(ListObjectsV2Command)
      .resolvesOnce({
        Contents: [
          { Key: 'db/main.cvd', ETag: '"1"' },
          { Key: 'db/readme.txt', ETag: '"x"' },
        ],
        IsTruncated: true,
        NextContinuationToken: 't',
      })
      .resolvesOnce({ Contents: [{ Key: 'db/daily.cld', ETag: '"2"' }], IsTruncated: false });
    const files = await listPrefix(
      new S3Client({ region: 'eu-west-1' }),
      'b',
      'db/',
      /\.(cvd|cld)$/,
    );
    expect([...files]).toEqual([
      ['main.cvd', '"1"'],
      ['daily.cld', '"2"'],
    ]);
  });
});
