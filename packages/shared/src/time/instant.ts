// Instants with an explicit offset (spec 010 CL-07, CR-10, H-5) [FR-167] [NFR-023].
// A string without `Z` or an offset would be read in the host zone (Lambda or CI `TZ`): it is refused everywhere.
import { DateTime } from 'luxon';
import { z } from 'zod';

export const INSTANT_WITH_OFFSET_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

function parse(value: string): DateTime | null {
  if (!INSTANT_WITH_OFFSET_PATTERN.test(value)) return null;
  const dt = DateTime.fromISO(value, { setZone: true });
  return dt.isValid ? dt : null;
}

/** Zod schema of an input instant: `Z` or an offset is required (`params.code: 'invalid_offset'`). */
export const OffsetInstantSchema = z.string().refine((v) => parse(v) !== null, {
  message: 'invalid_offset',
  params: { code: 'invalid_offset' },
});

/** UTC ISO 8601 instant (`...Z`, milliseconds) of an instant with an offset. Throws `RangeError` otherwise. */
export function toUtcIso(value: string): string {
  const dt = parse(value);
  if (dt === null) throw new RangeError(`instant without Z or offset: ${value}`);
  const iso = dt.toUTC().toISO();
  if (iso === null) throw new RangeError(`invalid instant: ${value}`);
  return iso;
}
