// Allowance banner [US-050] [US-067] [FR-148] [FR-149] [NFR-022] (CL-06): remaining imports, exhausted (with the reset
// date) or paused (with or without the resume date), and the "Enter a record manually" action. The wrapper reserves
// the banner height so the dashboard does not shift when the answer arrives (CLS).
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { Banner } from '../../components/ui/index.ts';
import '../../styles/imports.css';
import { useAllowanceGate } from './useAllowanceGate.ts';

export interface AllowanceBannerProps {
  /** Target of "Enter a record manually" (a pet's new record form, or the pets list). */
  manualHref?: string;
}

export function AllowanceBanner({ manualHref = '/app/pets' }: AllowanceBannerProps): ReactElement {
  const { t } = useTranslation('imports');
  const format = useUserFormat();
  const { isPending, isError, allowance, block } = useAllowanceGate();

  let body: ReactElement;
  if (isPending) {
    body = (
      <p className="imports-allowance__loading" role="status">
        {t('allowance.loading')}
      </p>
    );
  } else if (isError || !allowance) {
    body = (
      <Banner label={t('allowance.label')} tone="warning">
        {t('allowance.loadFailed')}
      </Banner>
    );
  } else if (block) {
    const text =
      block === 'monthly_imports'
        ? t('allowance.exhausted', {
            max: allowance.monthlyQuota,
            date: format.formatDate(allowance.resetsOn),
          })
        : allowance.pause?.resumesOn
          ? t('allowance.pausedUntil', { date: format.formatDate(allowance.pause.resumesOn) })
          : t('allowance.paused');
    body = (
      <Banner
        label={t('allowance.label')}
        tone="warning"
        action={
          <Link className="ui-button ui-button--secondary" to={manualHref}>
            {t('allowance.manualEntry')}
          </Link>
        }
      >
        {text}
      </Banner>
    );
  } else {
    body = (
      <Banner label={t('allowance.label')} tone="info">
        {t('allowance.remaining', { count: allowance.remaining })}
      </Banner>
    );
  }
  return <div className="imports-allowance">{body}</div>;
}
