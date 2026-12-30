// Rabies checks [US-051] [FR-154] [CL-11]: the rule checks of a status, grouped per vaccination (with the "does not
// count" mark) after the animal-level checks. Explanations are `rules:` keys with params (D16); dates in the user format.
import type { RuleCheck } from '@truffe-pet-health/shared/api/rules';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { CheckList, type CheckListItem, type CheckStatus } from '../components/ui/CheckList.tsx';
import { explanationKeyOf, formatParams } from './format.ts';

export interface RabiesCheckListProps {
  checks: readonly RuleCheck[];
}

const STATUS_MAP: Record<RuleCheck['status'], CheckStatus> = {
  pass: 'pass',
  fail: 'fail',
  to_verify: 'verify',
  not_applicable: 'na',
  unknown: 'verify',
};

type Translate = (key: string, options?: Record<string, unknown>) => string;

function group(checks: readonly RuleCheck[]): { id: string; checks: RuleCheck[] }[] {
  const groups = new Map<string, RuleCheck[]>();
  for (const check of checks) {
    const id = check.vaccinationId ?? '';
    groups.set(id, [...(groups.get(id) ?? []), check]);
  }
  // Animal-level checks first.
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : 0))
    .map(([id, list]) => ({ id, checks: list }));
}

export function RabiesCheckList({ checks }: RabiesCheckListProps): ReactElement {
  const { t: typedT, i18n } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const format = useUserFormat();

  function itemOf(check: RuleCheck, index: number): CheckListItem {
    const params = formatParams(check.params, format);
    const key = explanationKeyOf(check.explanationKey);
    const known = i18n.exists(key, { ns: 'rules' });
    const rule = t(`ruleLabel.${check.ruleCode}`);
    return {
      id: `${check.ruleCode}-${String(index)}`,
      status: STATUS_MAP[check.status],
      statusLabel: t(`checkStatus.${check.status}`),
      text: (
        <>
          <strong>{rule === `ruleLabel.${check.ruleCode}` ? check.ruleCode : rule}</strong>
          {': '}
          {known ? t(key, params) : t(`check.generic.${check.status}`)}
        </>
      ),
    };
  }

  return (
    <div className="rules-checks">
      {group(checks).map((g) => {
        const date = g.checks
          .map((c) => c.params.vaccinationDate)
          .find((v) => typeof v === 'string');
        const noCount = g.checks.some((c) => c.counts === false);
        const label =
          g.id === ''
            ? t('check.title')
            : typeof date === 'string'
              ? t('check.vaccination', { date: format.formatDate(date) })
              : t('check.title');
        return (
          <div key={g.id} className="rules-checks__group">
            {g.id !== '' ? (
              <h4 className="rules-checks__title">
                {label}
                {noCount ? (
                  <span className="rules-checks__nocount"> · {t('checkStatus.doesNotCount')}</span>
                ) : null}
              </h4>
            ) : null}
            <CheckList label={label} items={g.checks.map(itemOf)} />
          </div>
        );
      })}
    </div>
  );
}
