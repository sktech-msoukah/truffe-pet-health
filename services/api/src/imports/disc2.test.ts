// Tests of the DISC-2 check [US-044] [FR-124] (CL-03).
import { GetCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { LEGAL_MANIFEST, setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { AcknowledgementRequiredError } from '../platform/errors.ts';
import { requireDisc2 } from './disc2.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const NOW = new Date('2027-01-15T00:00:00Z');

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setManifestForTests(undefined);
});

describe('requireDisc2', () => {
  it('[FR-124] passes with the current seq and reads strongly consistent', async () => {
    ddb.on(GetCommand).resolves({ Item: { consents: { disc2: { seq: 1, at: 'x' } } } });
    await expect(requireDisc2('u1', NOW)).resolves.toBe(1);
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input.ConsistentRead).toBe(true);
    expect(input.Key).toEqual({ PK: 'USER#u1', SK: 'PROFILE' });
  });

  it('[FR-124] [US-044] missing consent gives 409 ACKNOWLEDGEMENT_REQUIRED { docType, seq }', async () => {
    ddb.on(GetCommand).resolves({ Item: { consents: { terms: { seq: 1 } } } });
    const err = await requireDisc2('u1', NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcknowledgementRequiredError);
    expect(err).toMatchObject({
      code: 'ACKNOWLEDGEMENT_REQUIRED',
      details: { docType: 'disc2', seq: 1 },
    });
  });

  it('[FR-124] a missing profile is refused too', async () => {
    ddb.on(GetCommand).resolves({});
    await expect(requireDisc2('u1', NOW)).rejects.toBeInstanceOf(AcknowledgementRequiredError);
  });

  it('[FR-124] an older seq is refused with the current seq to accept; a deny is never cached', async () => {
    setManifestForTests([
      ...LEGAL_MANIFEST,
      {
        docType: 'disc2',
        seq: 2,
        versionLabel: '2',
        material: true,
        effectiveAt: '2027-01-10T00:00:00Z',
        catalogueKey: 'legal.disc2',
      },
    ]);
    ddb.on(GetCommand).resolvesOnce({ Item: { consents: { disc2: { seq: 1 } } } });
    await expect(requireDisc2('u1', NOW)).rejects.toMatchObject({ details: { seq: 2 } });
    ddb.on(GetCommand).resolves({ Item: { consents: { disc2: { seq: 2 } } } });
    await expect(requireDisc2('u1', NOW)).resolves.toBe(2);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
  });

  it('[FR-199] [US-067] stored seq 1 with a manifest at seq 2 (processor change) gives 409 { disc2, 2 }; seq 2 passes', async () => {
    setManifestForTests([
      ...LEGAL_MANIFEST,
      {
        docType: 'disc2',
        seq: 2,
        versionLabel: '2',
        material: true,
        effectiveAt: '2027-01-10T00:00:00Z',
        catalogueKey: 'legal.disc2',
        params: { processor: 'Other processor', region: 'non-eu' },
        processorFingerprint: 'f'.repeat(64),
      },
    ]);
    ddb.on(GetCommand).resolvesOnce({ Item: { consents: { disc2: { seq: 1 } } } });
    const err = await requireDisc2('u1', NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcknowledgementRequiredError);
    expect(err).toMatchObject({
      code: 'ACKNOWLEDGEMENT_REQUIRED',
      details: { docType: 'disc2', seq: 2 },
    });
    ddb.on(GetCommand).resolves({ Item: { consents: { disc2: { seq: 2 } } } });
    await expect(requireDisc2('u1', NOW)).resolves.toBe(2);
  });
});
