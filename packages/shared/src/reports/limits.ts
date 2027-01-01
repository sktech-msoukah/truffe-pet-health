// Limits of the health summary PDF (011, CL-06, CL-08) [FR-177] [NFR-011].

export const SUMMARY_LIMITS = {
  /** Rows per section, then "and N more not shown". */
  maxRowsPerSection: 200,
  /** Characters per free-text field, truncated with an ellipsis. */
  maxTextChars: 2_000,
  /** Rendered PDF guard (Lambda response limit with base64). */
  maxPdfBytes: 4 * 1024 * 1024,
  ownerNameMax: 80,
  ownerPhoneMin: 3,
  ownerPhoneMax: 30,
} as const;

/** Rate-limit scope of the summary route: 20 per hour per account, fail closed (CL-26). */
export const SUMMARY_RATE_SCOPE = 'summary-pdf-sub';
export const SUMMARY_RATE_LIMIT = { max: 20, windowSeconds: 3_600, failOpen: false } as const;
