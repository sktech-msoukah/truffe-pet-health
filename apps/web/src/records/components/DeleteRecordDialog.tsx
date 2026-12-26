// Delete confirmation of a record [US-030] [FR-082] (CL-14): explains what goes with the record (dose series,
// appointment), asks what to do with an active user-managed reminder (`reminders=cancel|keep`), sends `If-Match`.
// A large course answers 202 `deleting`: the same request is retried by the user until 204.
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { recordErrorState, useDeleteRecord } from '../../api/records.ts';
import { Alert, Button, Dialog } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../../pets/components/OfflineNote.tsx';

const CHOICES = ['cancel', 'keep'] as const;
export type ReminderChoice = (typeof CHOICES)[number];

/** True when the record has an active reminder the user manages (booster, antiparasitic recurrence). */
export function hasUserManagedReminder(linked: RecordView['linkedReminders']): boolean {
  return linked.some((r) => !r.managed && r.state === 'active');
}

export interface DeleteRecordDialogProps {
  open: boolean;
  /** Close without deleting (also used for "Reload" after a 409). */
  onClose: () => void;
  /** Called once the server answered 204. */
  onDeleted: () => void;
  petId: string;
  petName: string;
  recordId: string;
  category: RecordView['category'];
  /** Text shown in the confirmation sentence (the record title). */
  title: string;
  version: number;
  linkedReminders: RecordView['linkedReminders'];
  /** The record is a planned visit (its appointment reminder goes with it). */
  isAppointment?: boolean;
}

export function DeleteRecordDialog({
  open,
  onClose,
  onDeleted,
  petId,
  petName,
  recordId,
  category,
  title,
  version,
  linkedReminders,
  isAppointment = false,
}: DeleteRecordDialogProps): ReactElement {
  const { t } = useTranslation('records');
  const remove = useDeleteRecord();
  const needsChoice = hasUserManagedReminder(linkedReminders);
  const [choice, setChoice] = useState<ReminderChoice | null>(null);
  const [partial, setPartial] = useState(false);
  const offline = useOfflineAwareSubmit(run);
  const error = remove.isError ? recordErrorState(remove.error) : null;

  function run(): void {
    setPartial(false);
    remove.mutate(
      {
        petId,
        recordId,
        version,
        ...(needsChoice && choice ? { reminders: choice } : {}),
      },
      {
        onSuccess: (result) => {
          if (result) setPartial(true);
          else onDeleted();
        },
      },
    );
  }

  function close(): void {
    remove.reset();
    setPartial(false);
    setChoice(null);
    onClose();
  }

  const notes: string[] = [];
  if (category === 'medication') notes.push(t('delete.course'));
  if (isAppointment) notes.push(t('delete.appointment'));

  return (
    <Dialog
      open={open}
      onClose={close}
      busy={remove.isPending}
      title={t('delete.title')}
      description={t('delete.body', { title, petName })}
      className="records-delete"
      actions={
        <>
          <Button variant="secondary" disabled={remove.isPending} onClick={close}>
            {t('delete.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={
              offline.disabled ||
              (needsChoice && choice === null) ||
              error?.kind === 'version_conflict'
            }
            loading={remove.isPending}
            loadingLabel={t('delete.deleting')}
            onClick={() => {
              void offline.submit();
            }}
          >
            {t('delete.confirm')}
          </Button>
        </>
      }
    >
      {notes.map((note) => (
        <p key={note} className="records-delete__note">
          {note}
        </p>
      ))}
      {needsChoice ? (
        <fieldset className="records-delete__choice">
          <legend>{t('delete.remindersQuestion')}</legend>
          {CHOICES.map((value) => (
            <label key={value} className="records-delete__option">
              <input
                type="radio"
                name="reminders"
                value={value}
                checked={choice === value}
                disabled={remove.isPending}
                onChange={() => {
                  setChoice(value);
                }}
              />
              <span>
                {t(value === 'cancel' ? 'delete.remindersCancel' : 'delete.remindersKeep')}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <OfflineNote offline={offline.offline} />
      <div role="status" className="records-delete__live">
        {remove.isPending ? t('delete.deleting') : null}
        {partial ? <Alert tone="info">{t('delete.partial')}</Alert> : null}
      </div>
      {error ? (
        error.kind === 'version_conflict' ? (
          <Alert tone="warning" title={t('conflict.title')}>
            <p>{t('delete.conflict')}</p>
            <Button variant="secondary" onClick={close}>
              {t('conflict.reload')}
            </Button>
          </Alert>
        ) : error.kind === 'read_only' ? (
          <Alert tone="warning">{t('form.readOnlyPet')}</Alert>
        ) : (
          <Alert tone="danger">{t('delete.failed')}</Alert>
        )
      ) : null}
    </Dialog>
  );
}
