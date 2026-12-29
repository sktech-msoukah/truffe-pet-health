// Shared helpers of the rabies screens [US-051] [FR-154] (D16): explanation keys + params rendered through i18next,
// dates through `useUserFormat()`.
import type { UserFormat } from '../account/useUserFormat.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Params of an explanation: every `YYYY-MM-DD` value is shown in the user's date format. */
export function formatParams(
  params: Record<string, string | number | boolean>,
  format: UserFormat,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string')
      out[key] = ISO_DATE.test(value) ? format.formatDate(value) : value;
    else if (typeof value === 'number') out[key] = value;
    else out[key] = String(value);
  }
  return out;
}

/** Explanation keys are `rules:` keys; the namespace prefix is optional in the payload. */
export function explanationKeyOf(key: string): string {
  return key.startsWith('rules:') ? key.slice('rules:'.length) : key;
}
