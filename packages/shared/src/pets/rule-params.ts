// Provisional rule parameters of 003 (plan D13, A-05, OQ-1, OQ-2) [FR-049] [FR-050].
// These values come from the idea assessment and are NOT verified against EUR-Lex (A-05). They stay labelled
// `provisional: true` and the UI shows "rule being verified" until 009 publishes the rules catalogue and 009/010
// replace this module with the published rules version.

export const PETS_RULE_PARAMS = {
  provisional: true,
  /** Tattoos applied on or after this date are not accepted for EU travel (CL-05). */
  tattooCutoffDate: '2011-07-03',
  /** Passports issued on or after this date follow Regulation 2026/705; earlier ones the legacy 577/2013 model (CL-07). */
  passportTransitionDate: '2026-04-22',
  /** Legacy passports are accepted while today is before this date (CL-07). */
  legacyPassportAcceptedUntil: '2028-01-01',
} as const;

/**
 * Service-Public page on dangerous dog categories (CL-08). To be verified by technical-writer in T041 (OQ-7),
 * then confirmed by the owner.
 */
export const SERVICE_PUBLIC_DOG_CATEGORY_URL =
  'https://www.service-public.gouv.fr/particuliers/vosdroits/F1839';
