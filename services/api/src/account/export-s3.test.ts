// Tests of the real S3 seams of the export [FR-020] [FR-021] [NFR-029].
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { s3OpenFile, s3PresignGet, s3ZipWriter } from './export-s3.ts';

const s3 = mockClient(S3Client);

beforeEach(() => {
  s3.reset();
  process.env.EXPORTS_BUCKET_NAME = 'exports-bucket';
  process.env.DOCUMENTS_BUCKET_NAME = 'documents-bucket';
  process.env.AWS_REGION = 'eu-west-1';
  process.env.AWS_ACCESS_KEY_ID = 'AKIATESTTESTTESTTEST';
  process.env.AWS_SECRET_ACCESS_KEY = 'secret-for-tests';
});

describe('export S3 seams', () => {
  it('[FR-021] presigns a 5-minute GET with the attachment disposition', async () => {
    const url = new URL(
      await s3PresignGet({
        bucket: 'exports',
        key: 'exports/u/e.zip',
        filename: 'truffe-export-2026-12-22.zip',
        expiresInSeconds: 300,
      }),
    );
    expect(url.hostname).toContain('exports-bucket');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="truffe-export-2026-12-22.zip"',
    );
  });

  it('[FR-020] opens a source file from the documents bucket', async () => {
    s3.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from('x')]) as never });
    const stream = await s3OpenFile('documents', 'photos/u/p.jpg');
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
    expect(Buffer.concat(chunks)).toEqual(Buffer.from('x'));
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toEqual({
      Bucket: 'documents-bucket',
      Key: 'photos/u/p.jpg',
    });
  });

  it('[FR-020] streams the entries into one ZIP object on the exports bucket, no explicit KMS key', async () => {
    s3.on(PutObjectCommand).resolves({});
    const entries = async function* () {
      await Promise.resolve();
      yield { name: 'README.txt', data: Buffer.from('hello') };
      yield { name: 'files/a.bin', data: Readable.from([Buffer.from('abc')]) };
      yield { name: 'data.json', data: Buffer.from('{}') };
    };
    const { sizeBytes } = await s3ZipWriter(
      { bucket: 'exports', key: 'exports/u/e.zip' },
      entries(),
    );
    const put = s3.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(put.Bucket).toBe('exports-bucket');
    expect(put.Key).toBe('exports/u/e.zip');
    expect(put).not.toHaveProperty('SSEKMSKeyId');
    expect(sizeBytes).toBeGreaterThan(0);
    const body = put.Body as Buffer;
    expect(body.subarray(0, 2).toString()).toBe('PK');
    expect(body.length).toBe(sizeBytes);
  });

  it('[NFR-029] an entry source error rejects the whole write', async () => {
    s3.on(PutObjectCommand).resolves({});
    const entries = async function* () {
      await Promise.resolve();
      yield {
        name: 'files/bad',
        data: Readable.from(
          (function* () {
            yield Buffer.from('a');
            throw new Error('read failed');
          })(),
        ),
      };
    };
    await expect(s3ZipWriter({ bucket: 'exports', key: 'k' }, entries())).rejects.toThrow();
  });
});
