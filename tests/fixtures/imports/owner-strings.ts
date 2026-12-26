/**
 * Fictitious owner data of the 007 import fixtures (CL-10, CL-32, CL-36, D24).
 *
 * These strings are rendered on `owner-page.png` and must NEVER appear in an extraction fixture, a stored `PAGE#` or
 * `PROP#` item, or a log line. Stored-data tests, logger tests and the owner-run benchmark (T043) search for them.
 * All values are invented: no real person, address, phone number or e-mail address.
 */
export const OWNER_NAME = 'Zephyrine Quillfeather';
export const OWNER_ADDRESS = '12 Imaginary Lane, 99999 Faketown';
export const OWNER_PHONE = '+00 555 010 0199';
export const OWNER_EMAIL = 'zephyrine.quillfeather@example.invalid';

/** Every string above, plus the distinctive parts searched on their own. */
export const OWNER_STRINGS: readonly string[] = [
  OWNER_NAME,
  'Quillfeather',
  'Zephyrine',
  OWNER_ADDRESS,
  'Imaginary Lane',
  'Faketown',
  OWNER_PHONE,
  '555 010 0199',
  OWNER_EMAIL,
];
