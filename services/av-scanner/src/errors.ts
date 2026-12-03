// Typed errors of the AV scanner [PLT-05] [PFR-009] [PFR-010] [PFR-012].
// Messages never contain object keys or other user data (skill §5): handlers can log them as-is.

/** Stable machine-readable codes, used in logs and by the handlers to decide retry vs. failure. */
export const AvErrorCode = {
  CLAMD_START_FAILED: 'CLAMD_START_FAILED',
  CLAMD_UNAVAILABLE: 'CLAMD_UNAVAILABLE',
  CLAMD_TIMEOUT: 'CLAMD_TIMEOUT',
  CLAMD_ERROR: 'CLAMD_ERROR',
  DEFINITIONS_MISSING: 'DEFINITIONS_MISSING',
  INVALID_SCAN_TAGS: 'INVALID_SCAN_TAGS',
  INVALID_SCAN_EVENT: 'INVALID_SCAN_EVENT',
  EVENT_PUBLISH_FAILED: 'EVENT_PUBLISH_FAILED',
  FRESHCLAM_FAILED: 'FRESHCLAM_FAILED',
  FRESHCLAM_TIMEOUT: 'FRESHCLAM_TIMEOUT',
  DEFINITIONS_INVALID: 'DEFINITIONS_INVALID',
  OBJECT_TOO_LARGE: 'AV_OBJECT_TOO_LARGE',
} as const;

export type AvErrorCode = (typeof AvErrorCode)[keyof typeof AvErrorCode];

/** Base class of every scanner error. */
export class AvScannerError extends Error {
  readonly code: AvErrorCode;

  constructor(code: AvErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

/** clamd could not be started, reached, or answered `ERROR` / an unexpected reply. */
export class ClamdError extends AvScannerError {
  constructor(
    code:
      | typeof AvErrorCode.CLAMD_START_FAILED
      | typeof AvErrorCode.CLAMD_UNAVAILABLE
      | typeof AvErrorCode.CLAMD_TIMEOUT
      | typeof AvErrorCode.CLAMD_ERROR,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
  }
}

/** No usable definitions set (no `manifest.json` or no `main`/`daily` database): never tag (PFR-009). */
export class DefinitionsMissingError extends AvScannerError {
  constructor(message = 'AV definitions are not available yet', options?: ErrorOptions) {
    super(AvErrorCode.DEFINITIONS_MISSING, message, options);
  }
}

/** The scan tags to write do not match the data-model §2.1 formats. */
export class InvalidScanTagsError extends AvScannerError {
  constructor(message: string) {
    super(AvErrorCode.INVALID_SCAN_TAGS, message);
  }
}

/** The `ScanCompleted` detail failed `ScanCompletedDetailSchema` (PFR-012). */
export class InvalidScanEventError extends AvScannerError {
  /** Paths of the invalid fields (never their values). */
  readonly paths: readonly string[];

  constructor(paths: readonly string[]) {
    super(AvErrorCode.INVALID_SCAN_EVENT, `invalid ScanCompleted detail: ${paths.join(', ')}`);
    this.paths = paths;
  }
}

/** `PutEvents` reported a failed entry. */
export class EventPublishError extends AvScannerError {
  readonly awsErrorCode: string | undefined;

  constructor(awsErrorCode: string | undefined) {
    super(
      AvErrorCode.EVENT_PUBLISH_FAILED,
      `ScanCompleted was not published (${awsErrorCode ?? 'unknown error'})`,
    );
    this.awsErrorCode = awsErrorCode;
  }
}

/** `freshclam` could not be started, exited with an error code, or ran past its timeout (PFR-010). */
export class FreshclamError extends AvScannerError {
  /** Exit code of the process (`null` when it was killed or never started). */
  readonly exitCode: number | null;

  constructor(
    code: typeof AvErrorCode.FRESHCLAM_FAILED | typeof AvErrorCode.FRESHCLAM_TIMEOUT,
    message: string,
    exitCode: number | null,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    this.exitCode = exitCode;
  }
}

/** A database file has no readable CVD/CLD header (truncated or corrupted download). */
export class DefinitionsInvalidError extends AvScannerError {
  constructor(message: string, options?: ErrorOptions) {
    super(AvErrorCode.DEFINITIONS_INVALID, message, options);
  }
}
