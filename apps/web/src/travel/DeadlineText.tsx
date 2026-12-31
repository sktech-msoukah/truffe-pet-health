// Deadline sentences and travel formatting [US-052] [FR-160] [FR-161] [NFR-022] (CL-05, CL-13): instants are shown in
// the destination zone with its name (never silently in the user's zone), dates in the user's date format.
import type { ChecklistItem } from '@truffe-pet-health/shared/api/travel';
import { useMemo, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { bindUserFormat, useUserFormat } from '../account/useUserFormat.ts';

export type Translate = (key: string, options?: Record<string, unknown>) => string;
export type Deadline = ChecklistItem['deadlines'][number];
type Params = Record<string, string | number | boolean>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

export interface TravelFormat {
  t: Translate;
  /** "Dublin time, IST". */
  zoneLabel: string;
  /** Formatted instant in the destination zone, e.g. "10 Dec 2026 10:00". */
  formatInstant: (iso: string) => string;
  formatDate: (date: string) => string;
  /** Params of a sentence: dates, instants (destination zone) and `zone` (the zone label). */
  formatParams: (params: Params) => Record<string, string | number>;
}

/** City and short zone name ("IST", or a GMT offset such as "GMT+1") of a zone, at `at` (default now). */
export function zoneName(
  zone: string,
  lang: string,
  at: Date = new Date(),
): { city: string; short: string } {
  const city = (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
  try {
    const short =
      new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: 'short' })
        .formatToParts(at)
        .find((p) => p.type === 'timeZoneName')?.value ?? zone;
    return { city, short };
  } catch {
    return { city, short: zone };
  }
}

/** Formatting bound to the destination zone of a result (`entry.zone`; the user's zone when it is unknown). */
export function useTravelFormat(zone: string | null | undefined): TravelFormat {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const user = useUserFormat();
  const destZone = zone ?? user.timeZone;
  return useMemo(() => {
    const dest = bindUserFormat(user.lang, destZone);
    const { city, short } = zoneName(destZone, user.lang);
    const zoneLabel = t('wizard.zoneLabel', { city, zone: short });
    const formatParams = (params: Params): Record<string, string | number> => {
      const out: Record<string, string | number> = {};
      for (const [key, value] of Object.entries(params)) {
        if (typeof value === 'string')
          out[key] = ISO_INSTANT.test(value)
            ? dest.formatDateTime(value)
            : ISO_DATE.test(value)
              ? user.formatDate(value)
              : value;
        else out[key] = typeof value === 'number' ? value : String(value);
      }
      out.zone = zoneLabel;
      return out;
    };
    return {
      t,
      zoneLabel,
      formatInstant: dest.formatDateTime,
      formatDate: user.formatDate,
      formatParams,
    };
  }, [t, user, destZone]);
}

export interface DeadlineTextProps {
  deadline: Deadline;
  /** Destination zone of the result (`entry.zone`). */
  zone: string | null | undefined;
}

/** One deadline sentence: instants in the destination zone with its name, dates in the user's format. */
export function DeadlineText({ deadline, zone }: DeadlineTextProps): ReactElement | null {
  const fmt = useTravelFormat(zone);
  if (deadline.kind === 'window_start' || deadline.kind === 'window_end') {
    if (!deadline.at) return null;
    return (
      <span>
        {fmt.t(`deadline.${deadline.kind}`, {
          at: fmt.formatInstant(deadline.at),
          zone: fmt.zoneLabel,
        })}
      </span>
    );
  }
  if (!deadline.date) return null;
  return <span>{fmt.t(`deadline.${deadline.kind}`, { date: fmt.formatDate(deadline.date) })}</span>;
}
