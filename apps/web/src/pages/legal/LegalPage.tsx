// Public legal pages [US-012] [FR-028] [FR-030] [NFR-021]: `/legal/:doc` renders the current
// manifest version of the document in the UI language, with its version label and effective date.
// Lazy route (chunk `legal`): the Markdown files are loaded on demand, keeping the LCP budget.
import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import { type LegalDocType, type LegalLang } from '@truffe-pet-health/shared/legal/manifest';
import { useEffect, useState, type ReactElement } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../../app/PageHeading.tsx';
import { useUserFormat } from '../../account/useUserFormat.ts';

const SAFE_URL = /^(https?:|mailto:|\/(?!\/)|#)/i;
/** Only http(s), mailto, in-site (`/path`) and fragment links survive. Raw HTML stays disabled. */
const urlTransform = (url: string): string => (SAFE_URL.test(url) ? url : '');

interface HastNode {
  type?: string;
  value?: string;
  tagName?: string;
  children?: HastNode[];
}
const textOf = (n: HastNode): string =>
  n.type === 'text' ? (n.value ?? '') : (n.children ?? []).map(textOf).join('');
const firstTh = (n: HastNode): HastNode | undefined =>
  n.tagName === 'th' ? n : n.children?.map(firstTh).find(Boolean);
/** Accessible name of a scrollable table region: its first column header. */
const tableLabel = (node: unknown): string | undefined => {
  const th = node ? firstTh(node) : undefined;
  return th ? textOf(th).trim() || undefined : undefined;
};

const components: Components = {
  h1: ({ children }) => <PageHeading>{children}</PageHeading>,
  a: ({ href, children }) =>
    href ? (
      /^(\/(?!\/)|#)/.test(href) ? (
        <Link to={href}>{children}</Link>
      ) : (
        <a href={href} rel="noopener noreferrer">
          {children}
        </a>
      )
    ) : (
      <>{children}</>
    ),
  table: ({ children, node }) => (
    // A scrollable region must be keyboard-focusable (axe scrollable-region-focusable, WCAG 2.1.1).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="legal-table" role="region" aria-label={tableLabel(node)} tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

/** Safe Markdown body: the first `#` heading is the focusable page `h1`. */
export function LegalMarkdown({ source }: { source: string }): ReactElement {
  return (
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components}>
      {source}
    </Markdown>
  );
}

/** URL segment to document type. `disc1` has no public page (it is a footer text). */
export const LEGAL_DOC_SLUGS = {
  terms: 'terms',
  privacy: 'privacy',
  'ai-disclaimer': 'ai-disclaimer',
  'legal-notice': 'legal-notice',
  accessibility: 'accessibility',
} as const satisfies Record<string, LegalDocType>;
export type LegalSlug = keyof typeof LEGAL_DOC_SLUGS;

// Lazy glob over the shared package content: one chunk per file, fetched only when read.
const FILES = import.meta.glob('../../../../../packages/shared/src/legal/content/*/*.md', {
  query: '?raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

function loadFile(path: string): Promise<string> | undefined {
  const loader = FILES[`../../../../../packages/shared/src/legal/${path}`];
  return loader?.();
}

interface Result {
  key: string;
  text: string | null;
}

export function LegalPage({ slug }: { slug: LegalSlug }): ReactElement {
  const { t, i18n } = useTranslation('legal');
  const lang: LegalLang = i18n.language.startsWith('en') ? 'en' : 'fr';
  const { formatDate } = useUserFormat();
  const entry = currentVersion(LEGAL_DOC_SLUGS[slug], new Date());
  const path = entry?.files?.[lang].path;
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${path ?? ''}#${attempt}`;

  useEffect(() => {
    let cancelled = false;
    const done = (text: string | null): void => {
      if (!cancelled) setResult({ key, text });
    };
    const pending = path ? loadFile(path) : undefined;
    if (!pending) {
      queueMicrotask(() => {
        done(null);
      });
    } else {
      pending.then(done, () => {
        done(null);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [path, key]);

  const current = result?.key === key ? result : null;
  const state = current
    ? current.text === null
      ? ({ status: 'error' } as const)
      : ({ status: 'ready', text: current.text } as const)
    : ({ status: 'loading' } as const);

  const titleKey = {
    terms: 'pages.terms.title',
    privacy: 'pages.privacy.title',
    'ai-disclaimer': 'pages.aiDisclaimer.title',
    'legal-notice': 'pages.legalNotice.title',
    accessibility: 'pages.accessibility.title',
  } as const;

  return (
    <article className="page legal-page" lang={lang}>
      {state.status === 'ready' ? (
        <LegalMarkdown source={state.text} />
      ) : (
        <PageHeading>{t(titleKey[slug])}</PageHeading>
      )}
      {state.status === 'loading' ? (
        <p role="status">{t('status.loading', { ns: 'common' })}</p>
      ) : null}
      {state.status === 'error' ? (
        <p role="alert">
          {t('routeError.body', { ns: 'common' })}{' '}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            {t('routeError.reload', { ns: 'common' })}
          </button>
        </p>
      ) : null}
      {entry ? (
        <p className="legal-page__version">
          {t('version.label', { version: entry.versionLabel })} ·{' '}
          {t('version.effective', {
            date: formatDate(entry.effectiveAt),
          })}
        </p>
      ) : null}
    </article>
  );
}
