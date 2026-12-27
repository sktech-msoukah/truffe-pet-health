// Record detail [US-030] [FR-081] [FR-082] [FR-213] [NFR-022]: fields per category, origin line, linked reminders,
// edit and delete. Never interprets a value (FR-079) and shows DISC-5 next to every dosage. T023 adds the course,
// appointment and profile sections through `RecordExtraSections` (no change needed here).
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { usePet } from '../api/pets.ts';
import { recordErrorState, useRecord } from '../api/records.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, DescriptionList, Skeleton } from '../components/ui/index.ts';
import { useNetworkStatus } from '../pwa/network-status.ts';
import { DeleteRecordDialog } from './components/DeleteRecordDialog.tsx';
import { OriginLine } from './components/OriginLine.tsx';
import { RecordDocuments } from './components/RecordDocuments.tsx';
import { RecordExtraSections } from './components/RecordExtraSections.tsx';
import { RecordVetCard } from './components/RecordVetCard.tsx';
import { recordRows } from './components/recordFields.tsx';
import '../styles/records.css';

function LinkedReminders({ record }: { record: RecordView }): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const linked = record.linkedReminders;
  return (
    <section aria-labelledby="record-linked" className="records-section">
      <h2 id="record-linked">{t('detail.linkedReminders')}</h2>
      {linked.length === 0 ? (
        <p>{t('detail.noReminder')}</p>
      ) : (
        <ul className="records-linked">
          {linked.map((reminder) => (
            <li key={reminder.seriesId} className="records-linked__item">
              <span className="records-linked__kind">
                {t(`detail.linkedKind.${reminder.kind}`)}
              </span>
              <span> · {t(`detail.linkedState.${reminder.state}`)}</span>
              {reminder.nextDueDate ? (
                <span>
                  {' '}
                  · {t('detail.nextDue', { date: format.formatDate(reminder.nextDueDate) })}
                </span>
              ) : null}
              {reminder.managed ? (
                <span className="records-linked__note"> · {t('detail.managedNote')}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {linked.some((r) => r.state === 'active') ? (
        <p>
          <Link to="/app/calendar">{t('detail.openReminder')}</Link>
        </p>
      ) : null}
    </section>
  );
}

/** 007 [FR-147]: an imported course whose dose reminders were never created links to the import's proposals. */
function DoseRemindersHint({ record }: { record: RecordView }): ReactElement | null {
  const { t } = useTranslation('imports');
  const importId = record.origin.importId;
  if (
    record.origin.type !== 'ai-import' ||
    !importId ||
    record.course?.state !== 'active' ||
    record.course.doseSeriesId !== undefined ||
    record.linkedReminders.some((r) => r.kind === 'dose')
  ) {
    return null;
  }
  return (
    <p className="records-dose-hint">
      <Link to={`/app/imports/${encodeURIComponent(importId)}/reminders`}>
        {t('entry.doseRemindersNotSet')}
      </Link>
    </p>
  );
}

export function RecordDetailPage(): ReactElement {
  const { t } = useTranslation(['records', 'pets']);
  const format = useUserFormat();
  const navigate = useNavigate();
  const { petId = '', recordId } = useParams();
  const record = useRecord(petId, recordId);
  const pet = usePet(petId);
  const { online } = useNetworkStatus();
  const [deleteOpen, setDeleteOpen] = useState(false);

  const back = (
    <p>
      <Link to={`/app/pets/${encodeURIComponent(petId)}/records`}>{t('detail.back')}</Link>
    </p>
  );

  if (record.isPending || pet.isPending) {
    return (
      <section className="page records-page" aria-busy="true">
        <PageHeading>{t('detail.title')}</PageHeading>
        {back}
        <Skeleton size="card" label={t('detail.loading')} />
      </section>
    );
  }
  if (record.isError || pet.isError) {
    const notFound = record.isError && recordErrorState(record.error).kind === 'not_found';
    return (
      <section className="page records-page">
        <PageHeading>{t('detail.title')}</PageHeading>
        {back}
        <Alert tone="danger">{notFound ? t('detail.notFound') : t('detail.error')}</Alert>
        {notFound ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              void record.refetch();
              void pet.refetch();
            }}
          >
            {t('timeline.retry')}
          </Button>
        )}
      </section>
    );
  }

  const data = record.data;
  const readOnly = pet.data.derived.readOnly;
  const base = `/app/pets/${encodeURIComponent(petId)}/records`;
  const categoryLabel = t(`category.${data.category}`);
  const isAppointment =
    data.category === 'visit' && data.linkedReminders.some((r) => r.kind === 'appointment');
  const warnings = data.warnings;

  return (
    <section className="page records-page">
      <PageHeading>{categoryLabel}</PageHeading>
      {back}
      {!online ? <Alert tone="info">{t('offline')}</Alert> : null}
      {readOnly ? <Alert tone="info">{t('detail.readOnlyPet')}</Alert> : null}
      {warnings.includes('echinococcus_owner_not_counted') ? (
        <Alert tone="warning" title={t('echinococcusWarning.title')}>
          {t('echinococcusWarning.body')}
        </Alert>
      ) : null}

      <section aria-labelledby="record-fields" className="records-section">
        <h2 id="record-fields">{t('detail.title')}</h2>
        <DescriptionList items={recordRows(data, t, format)} className="records-fields" />
        <OriginLine
          origin={data.origin}
          createdAt={data.createdAt}
          updatedAt={data.updatedAt}
          petId={petId}
        />
      </section>

      <LinkedReminders record={data} />
      {readOnly ? null : <DoseRemindersHint record={data} />}
      <RecordExtraSections petId={petId} record={data} pet={pet.data} readOnly={readOnly} />
      <RecordVetCard contact={data.vetContact} />
      <RecordDocuments
        petId={petId}
        petName={pet.data.pet.name}
        record={data}
        readOnly={readOnly}
        online={online}
      />

      {readOnly ? null : (
        <div className="page-actions records-actions">
          {online ? (
            <Link
              to={`${base}/${encodeURIComponent(data.recordId)}/edit`}
              className="ui-button ui-button--secondary"
            >
              {t('detail.edit')}
            </Link>
          ) : (
            <Button variant="secondary" disabled>
              {t('detail.edit')}
            </Button>
          )}
          <Button
            variant="danger"
            disabled={!online}
            onClick={() => {
              setDeleteOpen(true);
            }}
          >
            {t('detail.delete')}
          </Button>
        </div>
      )}

      <DeleteRecordDialog
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
        }}
        onDeleted={() => {
          void navigate(base, { replace: true, state: { recordDeleted: true } });
        }}
        petId={petId}
        petName={pet.data.pet.name}
        recordId={data.recordId}
        category={data.category}
        title={categoryLabel}
        version={data.version}
        linkedReminders={data.linkedReminders}
        isAppointment={isAppointment}
      />
    </section>
  );
}
