// Link to the public "Rules and sources" page [US-055] [FR-170]: placed in every DISC-4 block.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function RulesLink({ className }: { className?: string }): ReactElement {
  const { t } = useTranslation('rules');
  return (
    <Link to="/rules" {...(className ? { className } : {})}>
      {t('disc4.rulesLink')}
    </Link>
  );
}
