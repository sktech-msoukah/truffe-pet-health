// "Not covered" notice of 010 [FR-159] [NFR-022] (CL-31): no readiness result, only the official source link.
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/index.ts';
import '../styles/travel.css';

export interface NotCoveredProps {
  link: { label: string; url: string } | null | undefined;
}

export function NotCovered({ link }: NotCoveredProps): ReactElement {
  // The `travel` namespace is registered at runtime (lazy), so it is outside the typed catalogue.
  const t = useTranslation().t as unknown as (key: string) => string;
  return (
    <Alert tone="info" title={t('travel:notCovered.title')}>
      <p>{t('travel:notCovered.body')}</p>
      {link ? (
        <p>
          <a className="travel-target" href={link.url} target="_blank" rel="noopener noreferrer">
            {t('travel:notCovered.link')}
          </a>
        </p>
      ) : null}
    </Alert>
  );
}
