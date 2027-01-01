// Reminder and digest email rendering (CL-19, CL-21, FR-102 to FR-104): one email per user and slot, grouped by
// pet, with an optional "this week" digest section, in FR or EN, as accessible HTML plus a text part with the same
// content, and the RFC 8058 one-click headers. Texts come from the shared `email` catalogue (groups
// `reminderState`, `reminder`, `digest`, `unsubscribe`, ICU MessageFormat).
// A dose (005 CL-09, `dosageText` set) shows the dosage verbatim, escaped and never reformatted, followed by the DISC-5
// disclaimer (`email.dose.disc5`) once per email; the subject names the medication when the email holds one dose.
// The email never carries notes, address, phone, vet contact or document content: the input type has no such field.
// Dates arrive as ISO strings and are formatted per locale and time zone here, never interpolated raw.
import {
  DEFAULT_LANG,
  isSupportedLang,
  resources,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n';
import enTravel from '@truffe-pet-health/shared/i18n/en/travel.json';
import frTravel from '@truffe-pet-health/shared/i18n/fr/travel.json';
import { IntlMessageFormat } from 'intl-messageformat';
import { escapeHtml, type RenderedEmail } from '../identity/mail/templates.ts';

export type ReminderEmailState = keyof (typeof resources.fr.email)['reminderState'];

export interface ReminderEmailItem {
  /** Opaque occurrence id, used for the deep link only. */
  readonly occurrenceId: string;
  /** Groups the items of one pet (never rendered). */
  readonly petId: string;
  readonly petName: string;
  readonly title: string;
  /** `YYYY-MM-DD` (a local calendar date) or a full ISO instant (formatted in the user's zone). */
  readonly dueDate: string;
  /** Local `HH:mm`, when the occurrence has a time. */
  readonly dueTime?: string | undefined;
  readonly state: ReminderEmailState;
  /** Dose of a medication course: the dosage text exactly as the owner typed it (DISC-5 follows). */
  readonly dosageText?: string | undefined;
}

export interface DigestSection {
  readonly overdue: readonly ReminderEmailItem[];
  readonly upcoming: readonly ReminderEmailItem[];
}

/** A trip result change (010 CL-16): codes only, rendered through i18n here. */
export interface TripChangeEmailItem {
  readonly tripId: string;
  /** ISO 3166 destination code. */
  readonly destination: string;
  /** Overall status codes (`pass`, `action_needed`, ...). */
  readonly from: string;
  readonly to: string;
  /** Checklist item kind of the first changed item (`rabies_entry`, ...), when known. */
  readonly reasonItem?: string | undefined;
}

export interface RenderReminderEmailInput {
  readonly lang: string;
  /** IANA zone of the user (`account.preferences.timeZone`). */
  readonly timeZone: string;
  /** Web origin, e.g. `https://app.example.com` (no trailing slash needed). */
  readonly webBase: string;
  /** API origin for the `List-Unsubscribe` URL. */
  readonly apiBase: string;
  /** Unsubscribe token from `signUnsubscribeToken`. */
  readonly token: string;
  /** Value of the `env` message tag (`dev`, `prod`). */
  readonly env: string;
  /** Reminder items of the slot (may be empty for a digest-only email). */
  readonly items?: readonly ReminderEmailItem[];
  readonly digest?: DigestSection | undefined;
  /** Trip result changes (template kind `trip_change`), one section each. */
  readonly tripChanges?: readonly TripChangeEmailItem[] | undefined;
}

export interface RenderedNotificationEmail extends RenderedEmail {
  readonly kind: 'reminder' | 'digest' | 'trip_change';
  /** Pass to the mailer as `headers`. */
  readonly headers: Readonly<Record<string, string>>;
  /** Pass to the mailer as `tags`. */
  readonly tags: Readonly<Record<string, string>>;
}

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

const ICU = (
  message: string,
  lang: SupportedLang,
  values: Record<string, string | number>,
): string => String(new IntlMessageFormat(message, lang).format(values));

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Formats an ISO date or instant as `{ date, time? }` for the locale and zone. Throws on an invalid value. */
/** A title on one line: whitespace runs (line breaks included) become one space (004 rule, R-15). */
const oneLine = (v: string): string => v.replace(/\s+/gu, ' ').trim();

export function formatDue(
  dueDate: string,
  dueTime: string | undefined,
  lang: SupportedLang,
  timeZone: string,
): { date: string; time?: string } {
  const dateOnly = DATE_ONLY.exec(dueDate);
  if (dateOnly !== null) {
    const [, y, m, d] = dateOnly;
    const noon = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 12));
    if (Number.isNaN(noon.getTime())) throw new RangeError('Invalid dueDate');
    const date = new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(noon);
    return dueTime === undefined ? { date } : { date, time: dueTime };
  }
  const instant = new Date(dueDate);
  if (Number.isNaN(instant.getTime())) throw new RangeError('Invalid dueDate');
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone }).format(instant);
  const time =
    dueTime ?? new Intl.DateTimeFormat(lang, { timeStyle: 'short', timeZone }).format(instant);
  return { date, time };
}

interface Line {
  readonly title: string;
  readonly when: string;
  readonly state: string;
  readonly href: string;
  /** `Dosage: <text>` of a dose line, else undefined. */
  readonly dosage?: string;
}

/** Renders the reminder (and optional digest section) email of one user and slot. */
export function renderReminderEmail(input: RenderReminderEmailInput): RenderedNotificationEmail {
  const items = input.items ?? [];
  const digest = input.digest;
  const digestCount = (digest?.overdue.length ?? 0) + (digest?.upcoming.length ?? 0);
  const tripChanges = input.tripChanges ?? [];
  if (items.length === 0 && digestCount === 0 && tripChanges.length === 0)
    throw new RangeError('Nothing to render');

  const lang: SupportedLang = isSupportedLang(input.lang) ? input.lang : DEFAULT_LANG;
  const messages = resources[lang].email;
  const web = trimSlash(input.webBase);
  const api = trimSlash(input.apiBase);
  const token = encodeURIComponent(input.token);
  const manageUrl = `${web}/app/settings/notifications`;
  // No-domain mode (R-12): no API base -> no List-Unsubscribe headers (never a relative URL); no web base -> no in-body link.
  const unsubscribeUrl = web === '' ? undefined : `${web}/email/unsubscribe#t=${token}`;
  const kind = items.length > 0 ? 'reminder' : digestCount > 0 ? 'digest' : 'trip_change';

  const line = (item: ReminderEmailItem): Line => {
    const due = formatDue(item.dueDate, item.dueTime, lang, input.timeZone);
    const isDose = item.dosageText !== undefined;
    const when =
      due.time === undefined
        ? ICU(messages.reminder.dueOn, lang, { date: due.date })
        : ICU(isDose ? messages.dose.dueAt : messages.reminder.dueOnAt, lang, {
            date: due.date,
            time: due.time,
          });
    return {
      title: oneLine(item.title),
      when,
      state: messages.reminderState[item.state],
      href: `${web}/app/calendar?occurrence=${encodeURIComponent(item.occurrenceId)}`,
      ...(item.dosageText === undefined
        ? {}
        : { dosage: ICU(messages.dose.dosage, lang, { dosageText: item.dosageText }) }),
    };
  };

  const groupByPet = (list: readonly ReminderEmailItem[]) => {
    const groups = new Map<string, { petName: string; lines: Line[] }>();
    for (const item of list) {
      const group = groups.get(item.petId) ?? { petName: item.petName, lines: [] };
      group.lines.push(line(item));
      groups.set(item.petId, group);
    }
    return [...groups.values()].map((g) => ({
      heading: ICU(messages.reminder.petHeading, lang, { petName: g.petName }),
      lines: g.lines,
    }));
  };

  const tripTexts = (t: TripChangeEmailItem): { title: string; body: string; open: string } => {
    const n = resources[lang].notifications.tripResultChanged;
    const travel = lang === 'fr' ? frTravel : enTravel;
    const overall = travel.overall as Record<string, string>;
    const kinds = travel.item.kind as Record<string, string>;
    let destination = t.destination;
    try {
      destination =
        new Intl.DisplayNames(lang, { type: 'region' }).of(t.destination) ?? destination;
    } catch {
      /* keep the code */
    }
    const reason = t.reasonItem === undefined ? '' : (kinds[t.reasonItem] ?? t.reasonItem);
    const values = {
      destination,
      from: overall[t.from] ?? t.from,
      to: overall[t.to] ?? t.to,
      reason,
    };
    return {
      title: ICU(n.title, lang, values),
      body: ICU(n.body, lang, values).trim(),
      open: n.open,
    };
  };

  const allDoses = items.length > 0 && items.every((i) => i.dosageText !== undefined);
  const anyDose = items.some((i) => i.dosageText !== undefined);
  const onePet = new Set(items.map((i) => i.petId)).size === 1;
  const single = items.length === 1 ? items[0] : undefined;
  const subject =
    kind === 'digest'
      ? messages.digest.subject
      : kind === 'trip_change'
        ? tripChanges.length === 1
          ? tripTexts(tripChanges[0]!).title
          : ICU(messages.reminder.subject, lang, { count: tripChanges.length })
        : single?.dosageText !== undefined
          ? ICU(messages.dose.subject, lang, {
              title: oneLine(single.title),
              petName: single.petName,
            })
          : ICU(messages.reminder.subject, lang, { count: items.length });

  // Sections in display order. `level` is the heading level (h1 title, h2 pet or digest, h3 under the digest).
  interface Section {
    readonly level: 1 | 2 | 3 | 4;
    readonly heading: string;
    readonly intro?: string;
    readonly lines?: readonly Line[];
    readonly href?: string;
    readonly hrefLabel?: string;
  }
  const sections: Section[] = [];
  if (items.length > 0) {
    sections.push({
      level: 1,
      heading: allDoses ? messages.dose.title : messages.reminder.title,
      intro:
        allDoses && onePet
          ? ICU(messages.dose.intro, lang, { petName: items[0]!.petName })
          : messages.reminder.intro,
    });
    for (const g of groupByPet(items))
      sections.push({ level: 2, heading: g.heading, lines: g.lines });
  }
  const tripTop = items.length > 0 ? 2 : 1;
  for (const t of tripChanges) {
    const x = tripTexts(t);
    sections.push({
      level: tripTop,
      heading: x.title,
      intro: x.body,
      href: `${web}/app/trips/${encodeURIComponent(t.tripId)}`,
      hrefLabel: x.open,
    });
  }
  if (digest !== undefined && digestCount > 0) {
    const top = items.length > 0 || tripChanges.length > 0 ? 2 : 1;
    sections.push({ level: top, heading: messages.digest.title, intro: messages.digest.intro });
    const sub = (top + 1) as 2 | 3;
    const petLevel = (sub + 1) as 3 | 4;
    if (digest.overdue.length > 0) {
      sections.push({ level: sub, heading: messages.digest.overdueHeading });
      for (const g of groupByPet(digest.overdue)) {
        sections.push({ level: petLevel, heading: g.heading, lines: g.lines });
      }
    }
    if (digest.upcoming.length > 0) {
      sections.push({ level: sub, heading: messages.digest.upcomingHeading });
      for (const g of groupByPet(digest.upcoming)) {
        sections.push({ level: petLevel, heading: g.heading, lines: g.lines });
      }
    }
  }

  const calendarUrl = `${web}/app/calendar`;
  const footerLines = [messages.unsubscribe.footer, messages.unsubscribe.manageHint];

  const text = [
    messages.common.greeting,
    '',
    ...sections.flatMap((s) => [
      s.heading,
      ...(s.intro === undefined ? [] : [s.intro]),
      ...(s.href === undefined ? [] : [`${s.hrefLabel}: ${s.href}`]),
      ...(s.lines ?? []).flatMap((l) => [
        `- ${l.title}: ${l.when} (${l.state})`,
        ...(l.dosage === undefined ? [] : [`  ${l.dosage}`]),
        `  ${messages.reminder.openItem}: ${l.href}`,
      ]),
      '',
    ]),
    ...(digestCount > 0 ? [`${messages.digest.openCalendar}: ${calendarUrl}`, ''] : []),
    ...(anyDose ? [messages.dose.disc5, ''] : []),
    `${messages.reminder.manage}: ${manageUrl}`,
    ...(unsubscribeUrl === undefined ? [] : [`${messages.unsubscribe.link}: ${unsubscribeUrl}`]),
    '',
    ...footerLines,
    '',
    messages.common.signature,
    messages.common.automatic,
  ].join('\n');

  const link = (href: string, label: string): string =>
    `<a href="${escapeHtml(href)}" style="color:#0b4f9c;text-decoration:underline">${escapeHtml(label)}</a>`;

  const htmlSections = sections.map((s) => {
    const tag = `h${s.level}`;
    const size = [0, 20, 17, 15, 14][s.level] ?? 14;
    const head = `<${tag} style="font-size:${size}px;margin:16px 0 8px">${escapeHtml(s.heading)}</${tag}>`;
    const intro = s.intro === undefined ? '' : `<p>${escapeHtml(s.intro)}</p>`;
    const list =
      s.lines === undefined
        ? ''
        : `<ul style="padding-left:20px">${s.lines
            .map(
              (l) =>
                `<li style="margin-bottom:8px"><strong>${escapeHtml(l.title)}</strong><br>${escapeHtml(l.when)} (${escapeHtml(l.state)})${l.dosage === undefined ? '' : `<br>${escapeHtml(l.dosage)}`}<br>${link(l.href, messages.reminder.openItem)}</li>`,
            )
            .join('')}</ul>`;
    const open = s.href === undefined ? '' : `<p>${link(s.href, s.hrefLabel ?? '')}</p>`;
    return head + intro + open + list;
  });

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family:Arial,Helvetica,sans-serif;color:#222;background:#fff;line-height:1.5">',
    `<p>${escapeHtml(messages.common.greeting)}</p>`,
    ...htmlSections,
    ...(digestCount > 0 ? [`<p>${link(calendarUrl, messages.digest.openCalendar)}</p>`] : []),
    ...(anyDose
      ? [`<p style="color:#444;font-size:13px">${escapeHtml(messages.dose.disc5)}</p>`]
      : []),
    `<p>${link(manageUrl, messages.reminder.manage)}</p>`,
    `<p style="color:#444;font-size:13px">${footerLines.map(escapeHtml).join(' ')}${unsubscribeUrl === undefined ? '' : `<br>${link(unsubscribeUrl, messages.unsubscribe.link)}`}</p>`,
    `<p>${escapeHtml(messages.common.signature)}</p>`,
    `<p style="color:#444;font-size:12px">${escapeHtml(messages.common.automatic)}</p>`,
    '</body></html>',
  ].join('\n');

  return {
    subject,
    text,
    html,
    kind,
    headers:
      api === ''
        ? {}
        : {
            'List-Unsubscribe': `<${api}/v1/email/unsubscribe?t=${token}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
    tags: { kind, env: input.env },
  };
}
