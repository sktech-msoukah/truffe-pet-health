// Record origin and originals job of the confirm (007 CL-23, CL-27) [FR-134] [FR-143] [NFR-035].
// Saved records store `origin { type: 'ai-import', importId, confirmedAt, confirmedBy, editedFields[], sourceDocumentId?,
// sourcePage? }`. `sourceDocumentId` is the deterministic vault id the originals job gives an uploaded file when the
// originals are kept (`idFromKey(sub, 'document', 'imp-<importId>-<fileId>')`), or the vault docId of a vault source (always
// linked, CL-27). After `confirmed` the originals job is invoked asynchronously on `doc-processor`.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import type { ImportRecordOrigin } from '../../records/create.ts';
import { editedOf, fieldCatalogue, kindOf } from '../proposal-body.ts';
import { proposalIdOf } from '../repository.ts';

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** `fileId` and 1-based page of the field the proposal is mostly read from (the date, else the first sourced field). */
export function primarySource(proposal: PlainItem): { fileId: string; page: number } | undefined {
  const fields = rec(proposal.fields) ?? {};
  const order = ['date', ...Object.keys(fields)];
  for (const name of order) {
    const sources = rec(fields[name])?.sources;
    const first = Array.isArray(sources) ? rec(sources[0]) : undefined;
    if (first !== undefined && str(first.fileId) !== undefined && typeof first.page === 'number') {
      return { fileId: String(first.fileId), page: first.page };
    }
  }
  return undefined;
}

/** The origin of the record a proposal creates. `files` are the `FILE#` items of the import. */
export function recordOrigin(input: {
  sub: string;
  importId: string;
  proposal: PlainItem;
  files: readonly PlainItem[];
  keepOriginals: boolean;
  confirmedAt: string;
}): ImportRecordOrigin {
  const { proposal } = input;
  const catalogue = fieldCatalogue(kindOf(proposal));
  const editedFields = Object.keys(editedOf(proposal))
    .filter((n) => catalogue.includes(n))
    .slice(0, 30);
  const origin: ImportRecordOrigin = {
    importId: input.importId,
    proposalId: proposalIdOf(proposal),
    confirmedAt: input.confirmedAt,
    confirmedBy: input.sub,
    editedFields,
  };
  const source = primarySource(proposal);
  if (source !== undefined) {
    if (source.page >= 1 && source.page <= 20) origin.sourcePage = source.page;
    const file = input.files.find((f) => String(f.SK) === `FILE#${source.fileId}`);
    if (file?.source === 'vault' && str(file.docId) !== undefined)
      origin.sourceDocumentId = String(file.docId);
    else if (file !== undefined && file.source !== 'vault' && input.keepOriginals) {
      origin.sourceDocumentId = idFromKey(
        input.sub,
        'document',
        `imp-${input.importId}-${source.fileId}`,
      );
    }
  }
  return origin;
}

// ---------------------------------------------------------------------------
// Originals job (CL-27)
// ---------------------------------------------------------------------------

export interface OriginalsEvent {
  kind: 'import-originals';
  sub: string;
  importId: string;
}

export type OriginalsInvoker = (event: OriginalsEvent) => Promise<void>;

let lambda: LambdaClient | undefined;

const defaultInvoker: OriginalsInvoker = async (event) => {
  const functionName = process.env.DOC_PROCESSOR_FUNCTION_NAME;
  if (!functionName) throw new Error('Missing environment variable DOC_PROCESSOR_FUNCTION_NAME');
  lambda ??= new LambdaClient({});
  await lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(event)),
    }),
  );
};

let invoker: OriginalsInvoker = defaultInvoker;

/** Test hook: replaces the invoker; call without an argument to restore the Lambda one. */
export const setOriginalsInvoker = (fn?: OriginalsInvoker): void => {
  invoker = fn ?? defaultInvoker;
};

/** Asynchronous invoke of the `doc-processor` originals job (`InvocationType: 'Event'`). */
export const invokeOriginalsJob = (event: OriginalsEvent): Promise<void> => invoker(event);
