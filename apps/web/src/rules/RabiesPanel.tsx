// Rabies panel of the pet profile [US-051] [FR-152] [FR-154] [FR-155] [FR-170] [FR-042] [NFR-022] (CL-11, CL-12):
// status sentence, validity dates, checks per vaccination, classification, legal basis, rules version, DISC-4,
// actions for the missing information and the "status on another date" field. Computed on read by the API.
import { LocalDateSchema } from '@truffe-pet-health/shared/api/pets';
import type { RabiesAction, RabiesStatus } from '@truffe-pet-health/shared/api/rules';
import { shiftDate } from '@truffe-pet-health/shared/time/zone';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Button, Alert, Skeleton, TextField } from '../components/ui/index.ts';
import { Disc4 } from './Disc4.tsx';
import { RabiesCheckList } from './RabiesCheckList.tsx';
import { StaleWarning } from './StaleWarning.tsx';
import { useRabiesStatus } from './api.ts';
import '../styles/rules.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

const MIN_DATE = '2000-01-01';
const MAX_YEARS = 5;

function actionTarget(action: RabiesAction, petId: string): string | null {
  const pet = `/app/pets/${encodeURIComponent(petId)}`;
  switch (action) {
    case 'add_identification':
    case 'add_birth_date':
      return `${pet}/edit`;
    case 'add_vaccination':
      return `${pet}/records/new`;
    case 'enter_valid_until':
      return `${pet}/records?categories=vaccination`;
    case 'import_passport':
      return `/app/imports/new?petId=${encodeURIComponent(petId)}`;
    case 'discuss_with_vet':
      return null;
  }
}

function ruleName(t: Translate, code: string): string {
  const label = t(`ruleLabel.${code}`);
  return label === `ruleLabel.${code}` ? code : label;
}

function StatusSentence({ status }: { status: RabiesStatus }): ReactElement {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const format = useUserFormat();
  if (status.rules === null || status.missing.includes('rules_unavailable')) {
    return (
      <>
        <p className="rules-panel__status">
          <strong>{t('unavailable')}</strong>
        </p>
        <p>{t('unavailableBody')}</p>
      </>
    );
  }
  const d = (v: string | undefined): string => (v ? format.formatDate(v) : '');
  let long: string;
  switch (status.status) {
    case 'valid':
      long = t('status.valid.long', {
        validUntil: d(status.validUntil),
        daysLeft: status.daysLeft ?? 0,
      });
      break;
    case 'not_yet_valid':
      long = t('status.not_yet_valid.long', { validFrom: d(status.validFrom) });
      break;
    case 'expired':
      long = t('status.expired.long', { endedOn: d(status.endedOn) });
      break;
    case 'invalid': {
      const code = status.failedRule ?? '';
      const reasonKey = `status.invalid.reason.${code}`;
      const known = code !== '' && t(reasonKey) !== reasonKey;
      const reason = known ? t(reasonKey) : t('status.invalid.reason.other', { rule: code });
      long = t('status.invalid.long', { reason });
      break;
    }
    default:
      long = t('status.unknown.long');
  }
  const adviceKey = `status.invalid.advice.${status.failedRule ?? ''}`;
  return (
    <>
      <p className="rules-panel__status">
        <span className="rules-panel__badge">{t(`status.${status.status}.short`)}</span> {long}
      </p>
      {status.status === 'invalid' ? (
        <p>{t(adviceKey) !== adviceKey ? t(adviceKey) : t('status.invalid.advice.other')}</p>
      ) : null}
    </>
  );
}

function Classification({ status }: { status: RabiesStatus }): ReactElement | null {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const format = useUserFormat();
  const c = status.classification;
  if (!c) return null;
  let text: string;
  if (c.source === 'user') {
    const value = c.value === 'primary' || c.value === 'unknown' ? null : c.value;
    text = t('classification.setByYou', {
      value: value ? t(`classification.value.${value}`) : t('classification.computedUnknown'),
    });
  } else if (c.value === 'booster') text = t('classification.computedBooster');
  else if (c.value === 'unknown') text = t('classification.computedUnknown');
  else text = t('classification.computedPrimary');
  const previous = status.checks.find((k) => k.ruleCode === 'RULE-RAB-4')?.params
    .previousValidUntil;
  return (
    <>
      <p>
        {t('classification.label')}: {text}
      </p>
      {c.overriddenByRule && typeof previous === 'string' ? (
        <p>{t('classification.overridden', { date: format.formatDate(previous) })}</p>
      ) : null}
    </>
  );
}

function LegalBasis({ status }: { status: RabiesStatus }): ReactElement | null {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  if (!status.rules) return null;
  const entries = status.rules.legalBasis;
  return (
    <section aria-labelledby="rules-legal">
      <h3 id="rules-legal">{t('legal.title')}</h3>
      {entries.length === 0 ? (
        <p>{t('legal.empty')}</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.ruleCode}>
              <strong>{ruleName(t, entry.ruleCode)}</strong>
              {entry.citations.length > 0 ? `: ${entry.citations.join(', ')}` : null}
              {entry.links.length > 0 ? (
                <ul>
                  {entry.links.map((link) => (
                    <li key={link.url}>
                      <a href={link.url} target="_blank" rel="noopener noreferrer">
                        {link.label}
                      </a>{' '}
                      <span>({t('legal.externalSite')})</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Missing({ status, petId }: { status: RabiesStatus; petId: string }): ReactElement | null {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const missing = status.missing.filter((m) => m !== 'rules_unavailable');
  if (missing.length === 0 && status.actions.length === 0) return null;
  return (
    <section aria-labelledby="rules-missing">
      <h3 id="rules-missing">{t('missing.title')}</h3>
      {missing.length > 0 ? (
        <ul>
          {missing.map((m) => (
            <li key={m}>
              {t(`missing.${m}`)}
              {m === 'valid_until' ? ` ${t('missing.valid_until_note')}` : null}
            </li>
          ))}
        </ul>
      ) : null}
      {status.actions.length > 0 ? (
        <ul className="rules-panel__actions">
          {status.actions.map((action) => {
            const to = actionTarget(action, petId);
            return (
              <li key={action}>
                {to ? (
                  <Link className="rules-target" to={to}>
                    {t(`actions.${action}`)}
                  </Link>
                ) : (
                  t(`actions.${action}`)
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

function Details({ status, petId }: { status: RabiesStatus; petId: string }): ReactElement {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const format = useUserFormat();
  const showVet = status.vetValidFrom !== undefined && status.computedValidFrom !== undefined;
  return (
    <>
      <StatusSentence status={status} />
      {showVet ? (
        <dl className="rules-panel__dates">
          <dt>{t('panel.computedValidFrom')}</dt>
          <dd>{format.formatDate(status.computedValidFrom ?? '')}</dd>
          <dt>{t('panel.vetValidFrom')}</dt>
          <dd>{format.formatDate(status.vetValidFrom ?? '')}</dd>
          {status.validFrom ? (
            <>
              <dt>{t('panel.usedValidFrom')}</dt>
              <dd>{format.formatDate(status.validFrom)}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <Missing status={status} petId={petId} />
      <Classification status={status} />
      {status.checks.length > 0 ? (
        <section aria-labelledby="rules-checks">
          <h3 id="rules-checks">{t('check.title')}</h3>
          <RabiesCheckList checks={status.checks} />
        </section>
      ) : null}
      {status.rules ? (
        <>
          <p className="rules-panel__version">
            {t('versionUsed', { version: status.rules.version })}
          </p>
          <StaleWarning rules={status.rules} />
          <LegalBasis status={status} />
          <Disc4 rules={status.rules} />
        </>
      ) : null}
    </>
  );
}

export function RabiesPanel({ petId }: { petId: string }): ReactElement {
  const { t: typedT } = useTranslation('rules');
  const t = typedT as unknown as Translate;
  const format = useUserFormat();
  const [input, setInput] = useState('');
  const [date, setDate] = useState<string | undefined>(undefined);
  const [invalid, setInvalid] = useState(false);
  const [today, setToday] = useState<string | null>(null);
  const query = useRabiesStatus(petId, date);
  if (query.data && date === undefined && today !== query.data.date) setToday(query.data.date);

  function onChange(value: string): void {
    setInput(value);
    if (value === '') {
      setInvalid(false);
      setDate(undefined);
      return;
    }
    const max = today ? shiftDate(today, { years: MAX_YEARS }) : '9999-12-31';
    if (!LocalDateSchema.safeParse(value).success || value < MIN_DATE || value > max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDate(value);
  }

  function reset(): void {
    setInput('');
    setInvalid(false);
    setDate(undefined);
  }

  let body: ReactElement;
  if (query.isPending) {
    body = <Skeleton size="card" label={t('panel.loading')} />;
  } else if (query.isError) {
    body = (
      <Alert tone="danger">
        <p>{t('panel.error')}</p>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('panel.retry')}
        </Button>
      </Alert>
    );
  } else {
    body = <Details status={query.data} petId={petId} />;
  }

  return (
    <section aria-labelledby="pet-rabies" className="pets-section rules-panel" id="rabies">
      <h2 id="pet-rabies">{t('panel.title')}</h2>
      <TextField
        type="date"
        label={t('panel.otherDate.label')}
        hint={t('panel.otherDate.hint')}
        value={input}
        min={MIN_DATE}
        error={invalid ? t('panel.otherDate.invalid') : undefined}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      {date ? (
        <p className="rules-panel__other">
          {t('panel.otherDate.showing', { date: format.formatDate(date) })}{' '}
          <Button variant="ghost" onClick={reset}>
            {t('panel.otherDate.reset')}
          </Button>
        </p>
      ) : null}
      <div aria-live="polite" className="rules-panel__body">
        {body}
      </div>
    </section>
  );
}
