// DISC-4 [US-051] [FR-154] [FR-170] [CL-12]: "result based on the data you confirmed and rules version X (last verified
// on D)". Always shown next to a rabies result (panel); the fallback label tells when no version was in force on the date.
import type { RulesUsed } from '@truffe-pet-health/shared/api/rules';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { DisclaimerBox } from '../components/ui/DisclaimerBox.tsx';
import { RulesLink } from './RulesLink.tsx';

export interface Disc4Props {
  rules: Pick<RulesUsed, 'version' | 'lastVerifiedOn' | 'selection'>;
  /** Heading level, chosen by the caller to fit the page outline (default 3). */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

export function Disc4({ rules, headingLevel = 3, className }: Disc4Props): ReactElement {
  const { t } = useTranslation('rules');
  const format = useUserFormat();
  return (
    <DisclaimerBox
      heading={t('disc4.heading')}
      headingLevel={headingLevel}
      {...(className ? { className } : {})}
    >
      <p>
        {rules.lastVerifiedOn
          ? t('disc4.text', { v: rules.version, date: format.formatDate(rules.lastVerifiedOn) })
          : t('disc4.noDate', { v: rules.version })}
      </p>
      {rules.selection === 'current_fallback' ? <p>{t('fallback')}</p> : null}
      <p>
        <RulesLink className="rules-target" />
      </p>
    </DisclaimerBox>
  );
}
