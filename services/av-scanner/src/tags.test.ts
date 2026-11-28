import { GetObjectTaggingCommand, PutObjectTaggingCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidScanTagsError } from './errors.ts';
import { buildTagSet, readScanTags, writeScanTags, type ScanTags } from './tags.ts';

const s3Mock = mockClient(S3Client);
const REF = {
  bucket: 'truffe-pet-health-dev-documents-000000000000',
  key: 'uploads/sub-123/photo.jpg',
  versionId: 'v1',
};
const TAGS: ScanTags = { status: 'clean', engine: 'clamav-1.5.5', dbVersion: 'daily-27480' };

beforeEach(() => {
  s3Mock.reset();
});

describe('[PLT-05] [PFR-009] scan tags (data-model §2.1)', () => {
  it('[PFR-009] reads the three scan tags of the object version', async () => {
    s3Mock.on(GetObjectTaggingCommand).resolves({
      TagSet: [
        { Key: 'scan-status', Value: 'infected' },
        { Key: 'scan-engine', Value: 'clamav-1.5.5' },
        { Key: 'scan-db', Value: 'daily-27480' },
        { Key: 'other', Value: 'x' },
      ],
    });
    const tags = await readScanTags(REF);
    expect(tags.scan).toEqual({
      status: 'infected',
      engine: 'clamav-1.5.5',
      dbVersion: 'daily-27480',
    });
    expect(tags.hasScanStatus).toBe(true);
    expect(tags.tagSet).toHaveLength(4);
    expect(s3Mock.commandCalls(GetObjectTaggingCommand)[0]?.args[0].input).toEqual({
      Bucket: REF.bucket,
      Key: REF.key,
      VersionId: 'v1',
    });
  });

  it('[PFR-009] reports no scan-status on an unscanned object (no version id)', async () => {
    s3Mock.on(GetObjectTaggingCommand).resolves({});
    const tags = await readScanTags({ bucket: REF.bucket, key: REF.key });
    expect(tags).toEqual({ scan: {}, hasScanStatus: false, tagSet: [] });
    expect(
      s3Mock.commandCalls(GetObjectTaggingCommand)[0]?.args[0].input.VersionId,
    ).toBeUndefined();
  });

  it('[PFR-009] skips objects whose scan-status has an unknown value', async () => {
    s3Mock
      .on(GetObjectTaggingCommand)
      .resolves({ TagSet: [{ Key: 'scan-status', Value: 'weird' }] });
    const tags = await readScanTags(REF);
    expect(tags.hasScanStatus).toBe(true);
    expect(tags.scan.status).toBeUndefined();
  });

  it('[PFR-009] writes scan-status, scan-engine and scan-db, keeping other tags', async () => {
    s3Mock.on(PutObjectTaggingCommand).resolves({});
    await writeScanTags(REF, TAGS, [
      { Key: 'other', Value: 'x' },
      { Key: 'scan-status', Value: 'error' },
    ]);
    expect(s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input).toEqual({
      Bucket: REF.bucket,
      Key: REF.key,
      VersionId: 'v1',
      Tagging: {
        TagSet: [
          { Key: 'other', Value: 'x' },
          { Key: 'scan-status', Value: 'clean' },
          { Key: 'scan-engine', Value: 'clamav-1.5.5' },
          { Key: 'scan-db', Value: 'daily-27480' },
        ],
      },
    });
  });

  it('[PFR-009] writes without a version id on unversioned refs', async () => {
    s3Mock.on(PutObjectTaggingCommand).resolves({});
    await writeScanTags({ bucket: REF.bucket, key: REF.key }, { ...TAGS, status: 'infected' });
    const input = s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input;
    expect(input?.VersionId).toBeUndefined();
    expect(input?.Tagging?.TagSet).toHaveLength(3);
  });

  it('[PFR-009] rejects tag values outside the data-model formats', () => {
    expect(() => buildTagSet({ ...TAGS, engine: 'other-1.0' })).toThrow(InvalidScanTagsError);
    expect(() => buildTagSet({ ...TAGS, dbVersion: '27480' })).toThrow(/dbVersion/);
    expect(() => buildTagSet({ ...TAGS, status: 'pending' as ScanTags['status'] })).toThrow(
      InvalidScanTagsError,
    );
  });

  it('[PFR-009] rejects a tag set above the S3 limit of 10 tags', () => {
    const existing = Array.from({ length: 8 }, (_, i) => ({ Key: `k${String(i)}`, Value: 'v' }));
    expect(() => buildTagSet(TAGS, existing)).toThrow(/max 10/);
    expect(buildTagSet(TAGS, existing.slice(0, 7))).toHaveLength(10);
  });
});
