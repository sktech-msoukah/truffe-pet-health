// Stale rules warning [US-051] [FR-170] [CL-12]: shown when a rule was not verified for too long (DISC-4), with the
// official source of each rule concerned.
import type { RulesUsed } from '@truffe-pet-health/shared/api/rules';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/index.ts';

export interface StaleWarningProps {
  rules: Pick<RulesUsed, 'stale' | 'staleRules' | 'legalBasis'>;
}

export function StaleWarning({ rules }: StaleWarningProps): ReactElement | null {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as (key: string, options?: Record<string, unknown>) => string;
  if (!rules.stale) return null;
  const links = (rules.staleRules ?? []).flatMap((ruleCode) => {
    const link = rules.legalBasis.find((b) => b.ruleCode === ruleCode)?.links[0];
    return link ? [{ ruleCode, url: link.url }] : [];
  });
  return (
    <Alert tone="warning" role="status">
      <p>{t('stale.warning')}</p>
      {links.length > 0 ? (
        <ul>
          {links.map((link) => (
            <li key={link.ruleCode}>
              <a href={link.url} target="_blank" rel="noopener noreferrer">
                {t('stale.link', { rule: ruleName(t, link.ruleCode) })}
              </a>{' '}
              <span>({t('legal.externalSite')})</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}

function ruleName(
  t: (key: string, options?: Record<string, unknown>) => string,
  ruleCode: string,
): string {
  const label = t(`ruleLabel.${ruleCode}`);
  return label === `ruleLabel.${ruleCode}` ? ruleCode : label;
}
