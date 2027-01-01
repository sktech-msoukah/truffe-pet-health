// Transactional email templates (plan D9, CL-10): subject, plain text and minimal HTML rendered from the
// shared `email` catalogue (ICU MessageFormat) in the recipient language. No images, no tracking, no links.
import {
  DEFAULT_LANG,
  isSupportedLang,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n/langs';
import enEmail from '@truffe-pet-health/shared/i18n/en/email.json';
import frEmail from '@truffe-pet-health/shared/i18n/fr/email.json';
import { IntlMessageFormat } from 'intl-messageformat';

// Only the `email` namespace is bundled (CL-25), not the whole i18n index.
const resources: Readonly<Record<SupportedLang, { email: typeof frEmail }>> = {
  fr: { email: frEmail },
  en: { email: enEmail },
};

const catalogue = resources.fr.email;

/** Groups of the `email` namespace rendered by 004 `notifications/templates.ts`, not by this mailer. */
const NOTIFICATION_EMAIL_GROUPS = [
  'reminderState',
  'reminder',
  'digest',
  'unsubscribe',
  'dose',
] as const;
type NotificationEmailGroup = (typeof NOTIFICATION_EMAIL_GROUPS)[number];

/** Template names of the `email` namespace (everything but `common` and the 004 notification groups). */
export type EmailTemplateName = Exclude<keyof typeof catalogue, 'common' | NotificationEmailGroup>;

export const EMAIL_TEMPLATE_NAMES = Object.keys(catalogue).filter(
  (name): name is EmailTemplateName =>
    name !== 'common' && !(NOTIFICATION_EMAIL_GROUPS as readonly string[]).includes(name),
);

/** ICU values: `{code}`, `{date}`, `{time}`. */
export type EmailParams = Readonly<Record<string, string | number>>;

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

interface TemplateMessages {
  subject: string;
  title: string;
  body: string;
  action?: string;
  ignore: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes the five HTML-significant characters. */
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

const format = (message: string, lang: SupportedLang, params: EmailParams): string =>
  String(new IntlMessageFormat(message, lang).format({ ...params }));

/** Renders one template in `lang` (unknown languages fall back to French, FR-033). */
export function renderEmail(
  template: EmailTemplateName,
  lang: string,
  params: EmailParams = {},
): RenderedEmail {
  const language: SupportedLang = isSupportedLang(lang) ? lang : DEFAULT_LANG;
  const messages = resources[language].email;
  const t = messages[template] as TemplateMessages;
  const common = messages.common;
  const f = (message: string): string => format(message, language, params);

  const subject = f(t.subject);
  const title = f(t.title);
  const paragraphs = [f(t.body), ...(t.action === undefined ? [] : [f(t.action)]), f(t.ignore)];
  const footer = [common.signature, common.automatic];

  const text = [
    common.greeting,
    '',
    title,
    '',
    ...paragraphs.flatMap((p) => [p, '']),
    ...footer,
  ].join('\n');

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${language}"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family:Arial,Helvetica,sans-serif;color:#222;line-height:1.5">',
    `<p>${escapeHtml(common.greeting)}</p>`,
    `<h1 style="font-size:18px">${escapeHtml(title)}</h1>`,
    ...paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    `<p>${escapeHtml(common.signature)}</p>`,
    `<p style="color:#666;font-size:12px">${escapeHtml(common.automatic)}</p>`,
    '</body></html>',
  ].join('\n');

  return { subject, text, html };
}

/** Notification types of 007 that also go by email (FR-126): the catalogue template of each. */
const IMPORT_EMAIL_TEMPLATES = {
  import_ready: 'importReady',
  import_failed: 'importFailed',
} as const satisfies Record<string, EmailTemplateName>;
export type ImportEmailType = keyof typeof IMPORT_EMAIL_TEMPLATES;

/**
 * Renders the `import_ready` / `import_failed` email (FR-126): a link to the import and a fixed sentence. It never
 * carries an extracted value, a file name or a pet name, so `url` is the only parameter.
 */
export function renderImportEmail(type: ImportEmailType, lang: string, url: string): RenderedEmail {
  return renderEmail(IMPORT_EMAIL_TEMPLATES[type], lang, { url });
}
