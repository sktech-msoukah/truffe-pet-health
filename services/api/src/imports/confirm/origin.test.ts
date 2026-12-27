// Origin of the records created by an import and the originals job [FR-143] [FR-214] [NFR-034] (CL-27, R-15).

import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it } from 'vitest';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { invokeOriginalsJob, primarySource, recordOrigin, setOriginalsInvoker } from './origin.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setOriginalsInvoker();
  delete process.env.DOC_PROCESSOR_FUNCTION_NAME;
});
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const IMPORT = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
const FILE = '01JH8Z3K6Q2W9V7R5T4N3M2P1B';
const AT = '2026-12-26T09:00:00.000Z';
const proposal = (over: Record<string, unknown> = {}) => ({
  SK: 'PROP#g1#rabies_vaccination#01JH8Z3K6Q2W9V7R5T4N3M2P1D',
  recordType: 'rabies_vaccination',
  fields: {
    product: { value: 'R', status: 'found', sources: [{ fileId: FILE, page: 3 }] },
    date: { value: '2026-03-01', status: 'found', sources: [{ fileId: FILE, page: 2 }] },
  },
  edited: { batch: 'A1', owner: 'x' },
  ...over,
});
const base = { sub: SUB, importId: IMPORT, confirmedAt: AT };

describe('recordOrigin (CL-27)', () => {
  it('[FR-143] the source page comes from the date field first', () => {
    expect(primarySource(proposal())).toEqual({ fileId: FILE, page: 2 });
    expect(primarySource(proposal({ fields: {} }))).toBeUndefined();
  });

  it('[FR-143] an uploaded file that is kept links the deterministic document id; the edited fields are only the catalogue ones', () => {
    const origin = recordOrigin({
      ...base,
      proposal: proposal(),
      files: [{ SK: `FILE#${FILE}`, source: 'upload' }],
      keepOriginals: true,
    });
    expect(origin).toMatchObject({
      importId: IMPORT,
      proposalId: '01JH8Z3K6Q2W9V7R5T4N3M2P1D',
      confirmedAt: AT,
      confirmedBy: SUB,
      editedFields: ['batch'],
      sourcePage: 2,
      sourceDocumentId: idFromKey(SUB, 'document', `imp-${IMPORT}-${FILE}`),
    });
  });

  it('[FR-143] originals not kept: no document link; a vault source always links its own document', () => {
    const upload = recordOrigin({
      ...base,
      proposal: proposal(),
      files: [{ SK: `FILE#${FILE}`, source: 'upload' }],
      keepOriginals: false,
    });
    expect(upload).not.toHaveProperty('sourceDocumentId');
    const vault = recordOrigin({
      ...base,
      proposal: proposal(),
      files: [{ SK: `FILE#${FILE}`, source: 'vault', docId: 'DOC1' }],
      keepOriginals: false,
    });
    expect(vault.sourceDocumentId).toBe('DOC1');
  });
});

describe('originals job (CL-27)', () => {
  it('[FR-214] the invoker receives the import-originals event; the default one needs DOC_PROCESSOR_FUNCTION_NAME', async () => {
    const seen: unknown[] = [];
    setOriginalsInvoker((e) => {
      seen.push(e);
      return Promise.resolve();
    });
    await invokeOriginalsJob({ kind: 'import-originals', sub: SUB, importId: IMPORT });
    expect(seen).toEqual([{ kind: 'import-originals', sub: SUB, importId: IMPORT }]);
    setOriginalsInvoker();
    await expect(
      invokeOriginalsJob({ kind: 'import-originals', sub: SUB, importId: IMPORT }),
    ).rejects.toThrow('DOC_PROCESSOR_FUNCTION_NAME');
  });
});
