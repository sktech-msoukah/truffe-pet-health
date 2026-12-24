// Weight log [US-023] [FR-059] [FR-060] [FR-061] [NFR-002] [NFR-022] [NFR-023]: range selector, SVG chart,
// table, add/edit dialog, delete confirmation. Never interprets a weight (CL-16): numbers and dates only.
import { type WeightEntry, type WeightInput } from '@truffe-pet-health/shared/api/pets';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { useUserFormat } from '../account/useUserFormat.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  petErrorState,
  useAddWeight,
  useDeleteWeight,
  useIdempotencyKey,
  usePet,
  useUpdateWeight,
  useWeights,
} from '../api/pets.ts';
import { Alert, Button, Dialog, SegmentedControl } from '../components/ui/index.ts';
import { WeightChart } from './components/WeightChart.tsx';
import { WeightForm } from './components/WeightForm.tsx';
import { WeightTable } from './components/WeightTable.tsx';
import { OfflineNote } from './components/OfflineNote.tsx';
import { rangeStart, WEIGHT_RANGES, type WeightRange } from './components/weightRange.ts';

type Editing = { kind: 'add' } | { kind: 'edit'; entry: WeightEntry } | null;

export function WeightPage(): ReactElement {
  const { t } = useTranslation('pets');
  const format = useUserFormat();
  const petId = useParams().petId ?? '';
  const pet = usePet(petId);
  const weights = useWeights(petId);
  const add = useAddWeight(petId);
  const update = useUpdateWeight(petId);
  const remove = useDeleteWeight(petId);
  const key = useIdempotencyKey();
  const [range, setRange] = useState<WeightRange>('1y');
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<WeightEntry | null>(null);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const offlineDelete = useOfflineAwareSubmit(confirmDelete);

  const name = pet.data?.pet.name ?? '';
  const today = todayInZone(format.timeZone);
  const kgText = (value: number): string =>
    format.formatNumber(value, { maximumFractionDigits: 1 });
  const kgLabel = (value: number): string => t('weight.value', { value: kgText(value) });
  const separator = format.formatNumber(1.1).charAt(1) || '.';

  const heading = <PageHeading>{t('weight.title', { name })}</PageHeading>;
  const back = (
    <p>
      <Link to={`/app/pets/${petId}`}>{t('weight.backToProfile')}</Link>
    </p>
  );

  if (weights.isPending || pet.isPending) {
    return (
      <section className="page" aria-busy="true">
        {heading}
        <p role="status">{t('weight.loading')}</p>
      </section>
    );
  }
  if (weights.isError || pet.isError) {
    return (
      <section className="page">
        {heading}
        {back}
        <Alert tone="danger">{t('weight.error')}</Alert>
      </section>
    );
  }

  const readOnly = weights.data.readOnly || pet.data.derived.readOnly;
  const limitReached = weights.data.count >= weights.data.max;
  const start = rangeStart(range, format.timeZone);
  const visible = weights.data.items.filter((e) => start === undefined || e.date >= start);
  const sorted = [...visible].sort((a, b) => (a.date < b.date ? -1 : 1));

  let summary = '';
  if (sorted.length === 1) {
    summary = t('weight.chart.summarySingle', {
      first: format.formatDate(sorted[0]!.date),
      value: kgLabel(sorted[0]!.kg),
    });
  } else if (sorted.length > 1) {
    const kgs = sorted.map((e) => e.kg);
    summary = t('weight.chart.summary', {
      count: sorted.length,
      first: format.formatDate(sorted[0]!.date),
      last: format.formatDate(sorted[sorted.length - 1]!.date),
      min: kgLabel(Math.min(...kgs)),
      max: kgLabel(Math.max(...kgs)),
    });
  }

  function closeForm(): void {
    setEditing(null);
    setFormError(undefined);
  }

  function failure(error: unknown): string {
    const state = petErrorState(error);
    return state.kind === 'limit_reached'
      ? t('weight.limit', { max: state.max ?? weights.data?.max ?? 0 })
      : t('weight.form.failed');
  }

  function save(input: WeightInput): void {
    setFormError(undefined);
    const done = (): void => {
      key.renew();
      closeForm();
      setMessage(t('weight.form.saved'));
    };
    if (editing?.kind === 'edit') {
      update.mutate(
        { weightId: editing.entry.weightId, version: editing.entry.version, body: input },
        {
          onSuccess: done,
          onError: (e) => {
            setFormError(failure(e));
          },
        },
      );
    } else {
      add.mutate(
        { body: input, idempotencyKey: key.current() },
        {
          onSuccess: done,
          onError: (e) => {
            setFormError(failure(e));
          },
        },
      );
    }
  }

  function confirmDelete(): void {
    if (!deleting) return;
    remove.mutate(
      { weightId: deleting.weightId, version: deleting.version },
      {
        onSuccess: () => {
          setDeleting(null);
          setMessage(t('weight.deleteConfirm.done'));
        },
      },
    );
  }

  const addButton =
    !readOnly && !limitReached ? (
      <Button
        disabled={offlineDelete.disabled}
        onClick={() => {
          setMessage(null);
          setEditing({ kind: 'add' });
        }}
      >
        {t('weight.add')}
      </Button>
    ) : null;

  return (
    <section className="page">
      {heading}
      {back}
      <div aria-live="polite">{message ? <Alert tone="success">{message}</Alert> : null}</div>
      <OfflineNote offline={offlineDelete.offline} />
      {limitReached && !readOnly ? (
        <Alert tone="warning">{t('weight.limit', { max: weights.data.max })}</Alert>
      ) : null}
      {weights.data.items.length === 0 ? (
        <div>
          <h2>{t('weight.empty.title')}</h2>
          <p>{t('weight.empty.body')}</p>
          {addButton}
        </div>
      ) : (
        <>
          <div className="page-actions">
            <SegmentedControl
              legend={t('weight.ranges.label')}
              value={range}
              onChange={setRange}
              options={WEIGHT_RANGES.map((value) => ({
                value,
                label: t(`weight.ranges.${value}`),
              }))}
            />
            {addButton}
          </div>
          {sorted.length === 0 ? (
            <div>
              <h2>{t('weight.empty.title')}</h2>
            </div>
          ) : (
            <>
              <WeightChart
                points={sorted.map((e) => ({ date: e.date, kg: e.kg }))}
                label={`${t('weight.chart.label')}. ${summary}`}
                xAxisLabel={t('weight.chart.xAxis')}
                yAxisLabel={t('weight.chart.yAxis')}
                formatDate={format.formatDate}
                formatKg={kgText}
              />
              <WeightTable
                petName={name}
                entries={sorted}
                readOnly={readOnly}
                disabled={offlineDelete.disabled}
                onEdit={(entry) => {
                  setMessage(null);
                  setEditing({ kind: 'edit', entry });
                }}
                onDelete={(entry) => {
                  setMessage(null);
                  setDeleting(entry);
                }}
              />
            </>
          )}
        </>
      )}

      <Dialog
        open={editing !== null}
        onClose={closeForm}
        busy={add.isPending || update.isPending}
        title={editing?.kind === 'edit' ? t('weight.form.editTitle') : t('weight.form.addTitle')}
      >
        <WeightForm
          {...(editing?.kind === 'edit' ? { initial: editing.entry } : {})}
          today={today}
          separator={separator}
          busy={add.isPending || update.isPending}
          serverError={formError}
          onSubmit={save}
          onCancel={closeForm}
        />
      </Dialog>

      <Dialog
        open={deleting !== null}
        onClose={() => {
          setDeleting(null);
        }}
        busy={remove.isPending}
        title={t('weight.deleteConfirm.title')}
        description={
          deleting
            ? t('weight.deleteConfirm.body', {
                date: format.formatDate(deleting.date),
                value: kgLabel(deleting.kg),
              })
            : undefined
        }
        actions={
          <>
            <Button
              variant="secondary"
              disabled={remove.isPending}
              onClick={() => {
                setDeleting(null);
              }}
            >
              {t('weight.deleteConfirm.cancel')}
            </Button>
            <Button
              variant="danger"
              disabled={offlineDelete.disabled}
              loading={remove.isPending}
              onClick={() => {
                void offlineDelete.submit();
              }}
            >
              {t('weight.deleteConfirm.confirm')}
            </Button>
          </>
        }
      >
        <OfflineNote offline={offlineDelete.offline} />
        {remove.isError ? <p role="alert">{t('weight.form.failed')}</p> : null}
      </Dialog>
    </section>
  );
}
