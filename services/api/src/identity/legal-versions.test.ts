// Tests of legal-versions.ts (plan D11, AP-04) [FR-003].
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../platform/logger.ts';
import {
  clearLegalVersionCache,
  getCurrentLegalVersion,
  getCurrentLegalVersions,
} from './legal-versions.ts';

const ddb = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  ddb.reset();
  clearLegalVersionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  vi.restoreAllMocks();
});

describe('legal-versions', () => {
  it('[FR-003] [D11] returns the highest published sequence of the language (descending query, Limit 1)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ seq: 3, versionLabel: '3' }] });
    const v = await getCurrentLegalVersion('terms', 'fr', 1000);
    expect(v).toEqual({ seq: 3, versionLabel: '3', lang: 'fr' });
    const input = ddb.commandCalls(QueryCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      TableName: 'main',
      ScanIndexForward: false,
      Limit: 1,
      ExpressionAttributeValues: { ':pk': 'LEGAL#terms', ':lang': 'fr#' },
    });
  });

  it('[FR-003] [D11] falls back to baseline seq 1 with a warning when nothing is published', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    ddb.on(QueryCommand).resolves({ Items: [] });
    const v = await getCurrentLegalVersion('privacy', 'en', 1000);
    expect(v).toEqual({ seq: 1, versionLabel: '1', lang: 'en' });
    expect(warn).toHaveBeenCalledWith(
      'LEGAL_VERSION_BASELINE',
      expect.objectContaining({ docType: 'privacy' }),
    );
  });

  it('[FR-003] [D11] caches for 60 s then queries again', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ seq: 2, versionLabel: '2' }] });
    await getCurrentLegalVersion('terms', 'fr', 1000);
    await getCurrentLegalVersion('terms', 'fr', 1000 + 59_999);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(1);
    await getCurrentLegalVersion('terms', 'fr', 1000 + 60_000);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(2);
  });

  it('[FR-003] [D11] caches per type and per language', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ seq: 2, versionLabel: '2' }] });
    await getCurrentLegalVersion('terms', 'fr', 1);
    await getCurrentLegalVersion('terms', 'en', 1);
    await getCurrentLegalVersion('privacy', 'fr', 1);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(3);
  });

  it('[FR-003] [D11] getCurrentLegalVersions resolves terms and privacy together', async () => {
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'LEGAL#terms', ':lang': 'en#' } })
      .resolves({
        Items: [{ seq: 4, versionLabel: '4' }],
      });
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'LEGAL#privacy', ':lang': 'en#' } })
      .resolves({
        Items: [{ seq: 2 }],
      });
    const v = await getCurrentLegalVersions('en', 5);
    expect(v.terms.seq).toBe(4);
    expect(v.privacy).toEqual({ seq: 2, versionLabel: '2', lang: 'en' });
  });
});
