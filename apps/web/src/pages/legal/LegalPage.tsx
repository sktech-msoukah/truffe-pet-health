// Public legal pages [US-012] [FR-028] [FR-030] [NFR-021]: `/legal/:doc` renders the current
// manifest version of the document in the UI language, with its version label and effective date.
// Lazy route (chunk `legal`): the Markdown files are loaded on demand, keeping the LCP budget.
import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import { type LegalDocType, type LegalLang } from '@truffe-pet-health/shared/legal/manifest';
import { useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../../app/PageHeading.tsx';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { renderMarkdown } from './markdown.tsx';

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
        renderMarkdown(state.text)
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
