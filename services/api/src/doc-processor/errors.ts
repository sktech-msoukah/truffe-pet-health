/** Why a vault file is refused by the pure pipeline (data-model 006 `reason` values, FR-119). */
export type DocFileErrorCode =
  | 'unsupported_format'
  | 'empty_file'
  | 'corrupted'
  | 'password_protected'
  | 'too_many_pages'
  | 'image_too_large';

export class DocFileError extends Error {
  constructor(
    readonly code: DocFileErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'DocFileError';
  }
}

/**
 * Memory pressure or allocation failures (V8 `RangeError: Array buffer allocation failed`, `Invalid typed array length`,
 * libvips `out of memory`): infrastructure faults, never the user's file. Callers rethrow them for the async retry.
 */
export const isMemoryFault = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false;
  if (err.name === 'RangeError') {
    return /allocation failed|invalid (typed )?array length|out of memory/i.test(err.message);
  }
  return /out of memory|cannot allocate memory|ENOMEM/i.test(err.message);
};
