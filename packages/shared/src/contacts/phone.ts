// Phone parsing and normalisation (CL-14, OQ-9) [FR-174]. Uses the `min` metadata of libphonenumber-js.
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min';

/** Default region when the owner's home country is unknown (the app launches in France). */
export const DEFAULT_PHONE_REGION: CountryCode = 'FR';

export type PhoneParseResult =
  { ok: true; e164: string; country?: string } | { ok: false; code: 'invalid_phone' };

/**
 * Parses a phone number typed by the owner. A number is accepted only when it is a **possible** number
 * for the region (or carries its own `+` country code). The `phoneE164` result is for `tel:` links.
 */
export function parsePhone(
  input: string,
  defaultRegion: string = DEFAULT_PHONE_REGION,
): PhoneParseResult {
  const text = input.trim();
  if (text.length === 0) return { ok: false, code: 'invalid_phone' };
  let parsed;
  try {
    parsed = parsePhoneNumberFromString(text, defaultRegion as CountryCode);
  } catch {
    return { ok: false, code: 'invalid_phone' };
  }
  if (!parsed?.isPossible()) return { ok: false, code: 'invalid_phone' };
  return parsed.country === undefined
    ? { ok: true, e164: parsed.number }
    : { ok: true, e164: parsed.number, country: parsed.country };
}

/** E.164 form of a possible number, or undefined. */
export function toE164(
  input: string,
  defaultRegion: string = DEFAULT_PHONE_REGION,
): string | undefined {
  const r = parsePhone(input, defaultRegion);
  return r.ok ? r.e164 : undefined;
}
