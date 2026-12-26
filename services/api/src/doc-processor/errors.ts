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
