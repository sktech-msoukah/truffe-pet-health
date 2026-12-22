// Limited mode [US-013] [FR-029] [NFR-022]: after declining the pending documents only Privacy settings
// (export, delete), the legal pages and sign-out stay available; everything else shows this explanation.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '../components/ui/index.ts';
import { PRIVACY_SETTINGS_PATH } from './ExportReadyBanner.tsx';

export interface LimitedModeProps {
  /** Goes back to the acceptance gate. */
  onReview: () => void;
}

export function LimitedMode({ onReview }: LimitedModeProps): ReactElement {
  const { t } = useTranslation('legal');
  return (
    <section className="page" aria-labelledby="limited-title">
      <h1 id="limited-title" className="page-heading" tabIndex={-1}>
        {t('limited.title')}
      </h1>
      <p>{t('limited.explain')}</p>
      <p>
        <Link to={PRIVACY_SETTINGS_PATH}>{t('limited.openPrivacy')}</Link>
      </p>
      <Button onClick={onReview}>{t('limited.action')}</Button>
    </section>
  );
}
