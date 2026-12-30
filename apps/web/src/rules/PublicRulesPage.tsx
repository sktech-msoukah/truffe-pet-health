// Public "Rules and sources" page [US-055] [FR-168] [FR-170] [NFR-022] [NFR-023] (CL-15): no sign-in,
// one section per rule, legal basis, last verification, official links, national notes, upcoming version.
// Lazy route `/rules`. Nothing about who edited the rules is shown.
import { type ReactElement, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, DescriptionList, Skeleton } from '../components/ui/index.ts';
import { useUserFormat } from '../account/useUserFormat.ts';
import { usePublicRules, type PublicRules, type PublicRulesLang } from './api.ts';
import '../styles/rules.css';

type Version = Extract<PublicRules, { status: 'published' }>['current'];
type Rule = Version['rules'][number];

function Section({ title, children }: { title: string; children: React.ReactNode }): ReactElement {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rules-page__section">
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ExternalLink({ url, label }: { url: string; label: string }): ReactElement {
  const { t } = useTranslation('rules');
  return (
    <a className="rules-target" href={url} target="_blank" rel="noopener noreferrer">
      {label} <span className="rules-page__external">({t('public.externalSite')})</span>
    </a>
  );
}

function RuleSection({ rule }: { rule: Rule }): ReactElement {
  const { t, i18n } = useTranslation('rules');
  const { formatDate } = useUserFormat();
  const id = useId();
  const paramLabel = (key: string): string =>
    i18n.exists(`rules:param.${key}`) ? t(`param.${key}` as 'param.minAgeDays') : key;
  const items = rule.params.map((p) => ({
    key: p.key,
    term: paramLabel(p.key),
    description: Array.isArray(p.value) ? p.value.join(', ') : String(p.value),
  }));
  return (
    <section aria-labelledby={id} className="rules-page__rule">
      <h3 id={id}>{rule.title}</h3>
      <p>{rule.text}</p>
      {items.length > 0 ? (
        <>
          <h4>{t('public.parameters')}</h4>
          <DescriptionList items={items} />
        </>
      ) : null}
      {rule.legalBasis.length > 0 ? (
        <>
          <h4>{t('public.legalBasis')}</h4>
          <ul>
            {rule.legalBasis.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </>
      ) : null}
      {rule.links.length > 0 ? (
        <>
          <h4>{t('public.links')}</h4>
          <ul>
            {rule.links.map((l) => (
              <li key={l.url}>
                <ExternalLink url={l.url} label={l.label} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="rules-page__verified">
        {rule.lastVerifiedOn
          ? t('public.lastVerified', { date: formatDate(rule.lastVerifiedOn) })
          : t('public.neverVerified')}
      </p>
      {rule.stale ? <Alert tone="warning">{t('stale.warning')}</Alert> : null}
    </section>
  );
}

function destinationName(code: string, lang: string): string {
  if (code === 'GB-NIR') return lang === 'fr' ? 'Irlande du Nord' : 'Northern Ireland';
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function VersionRules({ current }: { current: Version }): ReactElement {
  const { t, i18n } = useTranslation('rules');
  const { formatDate } = useUserFormat();
  return (
    <>
      <h2>{t('public.version', { version: current.version })}</h2>
      <p className="rules-page__version">
        {t('public.effectiveFrom', { date: formatDate(current.effectiveFrom) })} ·{' '}
        {t('public.publishedOn', { date: formatDate(current.publishedAt) })}
      </p>
      {current.rules.map((r) => (
        <RuleSection key={r.ruleCode} rule={r} />
      ))}
      {current.nationalNotes.length > 0 ? (
        <Section title={t('public.nationalNotes')}>
          <p>{t('public.nationalNotesInfo')}</p>
          <ul>
            {current.nationalNotes.map((n) => (
              <li key={`${n.destination}-${n.text}`}>
                <strong>
                  {t('public.nationalNote', {
                    destination: destinationName(n.destination, i18n.language),
                  })}
                </strong>
                <p>{n.text}</p>
                <p>{n.legalBasis}</p>
                {n.link?.url ? (
                  <ExternalLink url={n.link.url} label={n.link.label ?? n.link.url} />
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

export function PublicRulesPage(): ReactElement {
  const { t, i18n } = useTranslation('rules');
  const { formatDate } = useUserFormat();
  const lang: PublicRulesLang = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'fr';
  const query = usePublicRules(lang);
  const data = query.data;
  return (
    <section className="page rules-page">
      <PageHeading>{t('public.title')}</PageHeading>
      <p>{t('public.intro')}</p>
      {query.isPending ? <Skeleton size="list" count={3} label={t('public.loading')} /> : null}
      {query.isError ? (
        <Alert tone="danger">
          <p>{t('public.error')}</p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('public.retry')}
          </Button>
        </Alert>
      ) : null}
      {data?.status === 'not_published' ? (
        <Alert tone="info">{t('public.notPublished')}</Alert>
      ) : null}
      {data?.status === 'published' ? (
        <>
          <VersionRules current={data.current} />
          {data.upcoming ? (
            <Section title={t('public.upcoming.title')}>
              <p>
                {t('public.upcoming.body', {
                  version: data.upcoming.version,
                  date: formatDate(data.upcoming.effectiveFrom),
                })}
              </p>
            </Section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
