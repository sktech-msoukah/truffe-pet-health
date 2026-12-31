// Server-side date checks of a trip input (010 CL-01, CL-02): entry not in the past and within the horizon, judged on
// today's date IN THE DESTINATION ZONE (the zone of the published version; the profile zone when the destination is
// not covered). Shared by the quick check and the plan routes.
import { todayInZone } from '@truffe-pet-health/rules-engine';
import {
  refineTravelDatesAgainstToday,
  type TravelCheckInput,
} from '@truffe-pet-health/shared/api/travel';
import { z } from 'zod';
import { ValidationError } from '../platform/errors.ts';
import { toValidationIssues } from '../platform/middleware/validate.ts';
import { RulesContentInvalid, loadContent, readCatalog, selectForDate } from '../rules/catalog.ts';
import { rulesNow, rulesToday } from '../rules/common.ts';

/** Today's date in the destination zone of the version selected for the entry date (profile zone otherwise). */
export async function destinationToday(
  input: Pick<TravelCheckInput, 'destination' | 'entryDate'>,
  profileZone: string,
): Promise<string> {
  const now = rulesNow();
  let zone = profileZone;
  try {
    const catalog = await readCatalog();
    const selected = selectForDate(catalog, input.entryDate, rulesToday(now));
    if (selected !== null) {
      zone =
        (await loadContent(selected.entry, catalog.packId)).countryZones[input.destination] ?? zone;
    }
  } catch (err) {
    if (!(err instanceof RulesContentInvalid)) throw err;
  }
  return todayInZone(zone, now);
}

const AgainstToday = (today: string) =>
  z
    .object({ entryDate: z.string() })
    .superRefine((v, ctx) => refineTravelDatesAgainstToday(v, today, ctx));

/** 400 `date_in_past` / `out_of_range` on `entryDate` (path prefixed with `location`). */
export function assertEntryDate(
  entryDate: string,
  today: string,
  location: 'body' | 'query' = 'body',
): void {
  const parsed = AgainstToday(today).safeParse({ entryDate });
  if (parsed.success) return;
  const issues = toValidationIssues(location, parsed.error.issues).map((i) => ({
    ...i,
    path: i.path.map((p) => (p === 'entryDate' && location === 'query' ? 'date' : p)),
  }));
  throw new ValidationError({ details: { issues } });
}
