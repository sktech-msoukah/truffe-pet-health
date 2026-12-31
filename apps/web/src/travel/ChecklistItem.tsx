// Checklist items of a trip [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [NFR-022] (CL-05, CL-13, CL-14):
// status word + sentence, deadlines in the destination zone, actions as links, legal basis with version, last
// verification, official link and the stale warning.
import type { ChecklistItem } from '@truffe-pet-health/shared/api/travel';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert.tsx';
import { CheckList, type CheckListItem, type CheckStatus } from '../components/ui/CheckList.tsx';
import { StaleWarning } from '../rules/StaleWarning.tsx';
import { DeadlineText, useTravelFormat, type Translate } from './DeadlineText.tsx';
import '../styles/travel.css';

const STATUS_MAP: Record<ChecklistItem['status'], CheckStatus> = {
  pass: 'pass',
  action_needed: 'verify',
  fail: 'fail',
  cannot_determine: 'verify',
  not_required: 'na',
};

type Action = ChecklistItem['actions'][number];

/** App path of an action (null: text only). Links go to the existing record, pet and import screens. */
export function actionPath(action: Action, petId: string | undefined): string | null {
  switch (action) {
    case 'add_vaccination':
    case 'record_treatment':
      return petId ? `/app/pets/${petId}/records/new` : null;
    case 'enter_valid_until':
      return petId ? `/app/pets/${petId}/records` : null;
    case 'add_identification':
    case 'add_birth_date':
    case 'add_passport':
      return petId ? `/app/pets/${petId}/edit` : null;
    case 'import_passport':
      return '/app/imports/new';
    case 'discuss_with_vet':
      return null;
  }
}

export interface ChecklistItemsProps {
  items: readonly ChecklistItem[];
  /** Accessible name of the list. */
  label: string;
  /** Pet the items belong to (targets of the actions); absent for trip-level items. */
  petId?: string;
  /** Destination zone (`result.entry.zone`). */
  zone: string | null | undefined;
}

export function ChecklistItems({ items, label, petId, zone }: ChecklistItemsProps): ReactElement {
  const { i18n } = useTranslation('travel');
  const fmt = useTravelFormat(zone);
  const { t } = fmt;

  function toCheckItem(item: ChecklistItem, index: number): CheckListItem {
    const reason = item.reasonKey; // suffix only (contract `^[a-z_]{1,40}$`): key = travel:item.<item>.<reason>
    const params = fmt.formatParams(item.params);
    const sentenceKey = `item.${item.item}.${reason}`;
    const sentence = i18n.exists(sentenceKey, { ns: 'travel' })
      ? t(sentenceKey, params)
      : t(`status.${item.status}`);
    const legalKey = item.rule ? `rules:check.${item.rule.code}.${reason}` : null;
    const legal = legalKey && i18n.exists(legalKey) ? t(legalKey, params) : null;
    const showWarning = item.warning !== undefined && item.warning !== reason;
    return {
      id: `${item.item}-${String(index)}`,
      status: STATUS_MAP[item.status],
      statusLabel: t(`status.${item.status}`),
      text: (
        <>
          <strong>{t(`item.kind.${item.item}`)}</strong>
          {': '}
          {sentence}
        </>
      ),
      details: (
        <>
          {showWarning && item.warning ? (
            <Alert tone="warning">{t(`warning.${item.warning}`, params)}</Alert>
          ) : null}
          {item.deadlines.length > 0 ? (
            <ul className="trip-item__deadlines" aria-label={t('deadline.title')}>
              {item.deadlines.map((d) => (
                <li key={`${d.kind}-${d.at ?? d.date ?? ''}`}>
                  <DeadlineText deadline={d} zone={zone} />
                </li>
              ))}
            </ul>
          ) : null}
          {item.actions.length > 0 ? (
            <ul className="trip-item__actions">
              {item.actions.map((action) => {
                const path = actionPath(action, petId);
                return (
                  <li key={action}>
                    {path ? (
                      <Link className="travel-target" to={path}>
                        {t(`action.${action}`)}
                      </Link>
                    ) : (
                      t(`action.${action}`)
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {item.rule ? (
            <div className="trip-item__legal">
              {legal ? <p>{legal}</p> : null}
              <p>
                {t('rules.legalBasis')}
                {': '}
                {item.rule.citations.join(', ')}
                {item.rule.citations.length > 0 ? ' · ' : ''}
                {t('rules.version', { version: item.rule.version })}
                {item.rule.lastVerifiedOn
                  ? ` · ${t('rules.lastVerified', { date: fmt.formatDate(item.rule.lastVerifiedOn) })}`
                  : ''}
              </p>
              {item.rule.links.map((link) => (
                <p key={link.url}>
                  <a
                    className="travel-target"
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {link.label || t('rules.officialLink')}
                  </a>
                </p>
              ))}
              <StaleWarning
                rules={{
                  stale: item.rule.stale,
                  staleRules: [item.rule.code],
                  legalBasis: [{ ruleCode: item.rule.code, links: item.rule.links }] as never,
                }}
              />
            </div>
          ) : null}
        </>
      ),
    };
  }

  return <CheckList label={label} items={items.map(toCheckItem)} />;
}

export type { Translate };
