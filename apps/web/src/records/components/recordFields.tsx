// Field rows of a record per category [US-030] [FR-081]. Everything is displayed as stored: free texts render through
// `UserText` and are never translated, and condition fields are never interpreted (FR-079).
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { type TFunction } from 'i18next';
import { type ReactNode } from 'react';
import { Link } from 'react-router';
import { type UserFormat } from '../../account/useUserFormat.ts';
import { Disc5Notice, UserText, type DescriptionItem } from '../../components/ui/index.ts';

type TFn = TFunction<'records'>;
/** Keys built from stored enum values cannot be checked statically. */
type DynamicT = (key: string, options?: Record<string, unknown>) => string;
type Fields = Readonly<Record<string, unknown>>;

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` of a condition "since". */
function sinceText(value: string, t: DynamicT, format: UserFormat): string {
  if (/^[0-9]{4}$/.test(value)) return t('since.year', { date: value });
  if (/^[0-9]{4}-[0-9]{2}$/.test(value)) {
    const month = new Intl.DateTimeFormat(format.lang, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${value}-01T00:00:00Z`));
    return t('since.month', { date: month });
  }
  return t('since.day', { date: format.formatDate(value) });
}

function endText(end: unknown, t: DynamicT, format: UserFormat): string | undefined {
  if (typeof end !== 'object' || end === null) return undefined;
  const e = end as { type?: unknown; date?: unknown; count?: unknown };
  if (e.type === 'until' && typeof e.date === 'string')
    return t('detail.end.until', { date: format.formatDate(e.date) });
  if (e.type === 'days' && typeof e.count === 'number')
    return t('detail.end.days', { count: e.count });
  if (e.type === 'ongoing') return t('detail.end.ongoing');
  return undefined;
}

function valenceLabels(record: Fields, t: DynamicT): string | undefined {
  const valences = record.valences;
  if (!Array.isArray(valences) || valences.length === 0) return undefined;
  const other = str(record.otherLabel);
  return (valences as string[])
    .map((v) =>
      v === 'other' && other ? t('valence.otherNamed', { label: other }) : t(`valence.${v}`),
    )
    .join(', ');
}

function rabiesLabel(record: RecordView, t: DynamicT): ReactNode {
  const c = record.rabiesClassification;
  if (!c) return undefined;
  const base = t(`rabies.${c.value}`);
  if (c.source === 'user') return t('rabies.userSuffix', { label: base });
  const label = t('rabies.computedSuffix', { label: base });
  if (c.value !== 'unknown') return label;
  // CL-04 "Previous validity unknown": prompt to enter the previous vaccination's "valid until".
  return (
    <>
      {label}
      <p className="records-rabies-prompt">
        {t('rabies.unknownPrompt')}{' '}
        <Link to={`/app/pets/${encodeURIComponent(record.petId)}/records?categories=vaccination`}>
          {t('rabies.unknownPromptLink')}
        </Link>
      </p>
    </>
  );
}

/** The rows of the detail page (label + value), empty fields omitted. */
export function recordRows(record: RecordView, tFn: TFn, format: UserFormat): DescriptionItem[] {
  const t = tFn as unknown as DynamicT;
  const r = record as Fields;
  const rows: DescriptionItem[] = [];
  const label = (key: string): string => t(`detail.field.${key}`);
  const text = (key: string, value: string | undefined): void => {
    if (value) rows.push({ key, term: label(key), description: <UserText>{value}</UserText> });
  };
  const plain = (key: string, value: ReactNode | undefined): void => {
    if (value) rows.push({ key, term: label(key), description: value });
  };
  const date = (key: string, value: unknown): void => {
    const v = str(value);
    if (v) plain(key, format.formatDate(v));
  };

  plain('date', format.formatDate(record.date));
  const time = str(r.time);
  if (time) plain('time', time);

  switch (record.category) {
    case 'vaccination':
      plain('valences', valenceLabels(r, t));
      text('product', str(r.product));
      text('manufacturer', str(r.manufacturer));
      text('batch', str(r.batch));
      text('vetName', str(r.vetName));
      text('clinic', str(r.clinic));
      date('validFrom', r.validFrom);
      date('validUntil', r.validUntil);
      plain('rabiesClassification', rabiesLabel(record, t));
      break;
    case 'antiparasitic':
      if (str(r.type)) plain('type', t(`antiparasitic.type.${str(r.type)!}`));
      if (str(r.administeredBy))
        plain('administeredBy', t(`antiparasitic.administeredBy.${str(r.administeredBy)!}`));
      text('product', str(r.product));
      text('vetName', str(r.vetName));
      text('clinic', str(r.clinic));
      break;
    case 'medication': {
      text('medication', str(r.medication));
      const dosage = str(r.dosageText);
      if (dosage) {
        rows.push({
          key: 'dosageText',
          term: label('dosageText'),
          description: (
            <>
              <UserText className="records-dosage">{dosage}</UserText>
              <Disc5Notice label={t('dosage.label')}>{t('disc5')}</Disc5Notice>
            </>
          ),
        });
      }
      if (str(r.route)) plain('route', t(`route.${str(r.route)!}`));
      date('start', r.start);
      plain('end', endText(r.end, t, format));
      text('prescriber', str(r.prescriber));
      break;
    }
    case 'visit':
      if (str(r.status)) plain('status', t(`status.visit.${str(r.status)!}`));
      if (str(r.visitType)) plain('visitType', t(`visitType.${str(r.visitType)!}`));
      text('reason', str(r.reason));
      text('vetName', str(r.vetName));
      text('clinic', str(r.clinic));
      break;
    case 'condition':
      text('name', str(r.name));
      if (str(r.conditionType)) plain('conditionType', t(`conditionType.${str(r.conditionType)!}`));
      if (str(r.status)) plain('status', t(`status.condition.${str(r.status)!}`));
      if (str(r.since)) plain('since', sinceText(str(r.since)!, t, format));
      date('resolvedOn', r.resolvedOn);
      break;
  }
  const notes = str(r.notes);
  rows.push({
    key: 'notes',
    term: label('notes'),
    description: notes ? (
      <UserText className="records-notes">{notes}</UserText>
    ) : (
      t('detail.noNotes')
    ),
  });
  return rows;
}
