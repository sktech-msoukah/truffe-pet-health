// Deadline reminders from the trip checklist [US-056] [FR-171] [FR-172] [NFR-022] (CL-20, CL-21): nothing is created
// until the user confirms; created proposals are disabled; a 409 `proposal_outdated` refreshes the list.
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '@truffe-pet-health/shared/i18n/format';
import { Alert, Button, Checkbox, Dialog } from '../components/ui/index.ts';
import { outdatedProposals, useCreateDeadlineReminders, useIdempotencyKey } from './api.ts';
import type { DeadlineRemindersResponse } from './api.ts';
import type { Translate } from './DeadlineText.tsx';

type Proposal = DeadlineRemindersResponse['proposals'][number];

export interface CreateRemindersDialogProps {
  open: boolean;
  onClose: () => void;
  tripId: string;
  /** `deadlineProposals` of the trip view. */
  proposals: readonly Proposal[];
  /** Pet names by id (the `pets` of the trip view). */
  petNames: Readonly<Record<string, string>>;
  /** Destination label shown in each proposal wording. */
  destination: string;
}

export function CreateRemindersDialog({
  open,
  onClose,
  tripId,
  proposals,
  petNames,
  destination,
}: CreateRemindersDialogProps): ReactElement {
  const { t: typedT, i18n } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const mutation = useCreateDeadlineReminders();
  const key = useIdempotencyKey();
  const [list, setList] = useState<readonly Proposal[]>(proposals);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<{
    tone: 'success' | 'warning' | 'danger';
    text: string;
  }>();

  // Reset when the dialog opens or the proposals change (state adjusted during render, no effect).
  const [seen, setSeen] = useState<{ open: boolean; proposals: readonly Proposal[] }>();
  if (seen?.open !== open || seen.proposals !== proposals) {
    setSeen({ open, proposals });
    if (open) {
      setList(proposals);
      setSelected(new Set());
      setMessage(undefined);
      key.reset();
    }
  }

  const available = list.filter((p) => !p.created);

  function toggle(id: string, on: boolean): void {
    key.reset();
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function submit(ids: string[]): void {
    if (ids.length === 0 || mutation.isPending) return;
    setMessage(undefined);
    mutation.mutate(
      { tripId, proposalIds: ids, idempotencyKey: key.current() },
      {
        onSuccess: (data) => {
          key.reset();
          setList(data.proposals);
          setSelected(new Set());
          setMessage({
            tone: 'success',
            text: t('reminders.created', { count: data.created.length }),
          });
        },
        onError: (error) => {
          key.reset();
          const fresh = outdatedProposals(error);
          if (fresh.length > 0 || (error as { status?: number }).status === 409) {
            if (fresh.length > 0) setList(fresh);
            setSelected(new Set());
            setMessage({ tone: 'warning', text: t('reminders.outdated') });
          } else {
            setMessage({ tone: 'danger', text: error.message });
          }
        },
      },
    );
  }

  const lang = i18n.language;
  function dueText(p: Proposal): string {
    const date = formatDate(new Date(`${p.dueDate}T12:00:00Z`), lang, { timeZone: 'UTC' });
    return p.dueTime
      ? t('reminders.due', { date, time: p.dueTime })
      : t('reminders.dueDay', { date });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      title={t('reminders.dialogTitle')}
      description={t('reminders.dialogBody')}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('reminders.cancel')}
          </Button>
          <Button
            variant="secondary"
            disabled={available.length === 0}
            loading={mutation.isPending}
            onClick={() => {
              submit(available.map((p) => p.proposalId));
            }}
          >
            {t('reminders.confirmAll')}
          </Button>
          <Button
            disabled={selected.size === 0}
            loading={mutation.isPending}
            onClick={() => {
              submit([...selected]);
            }}
          >
            {t('reminders.confirm')}
          </Button>
        </>
      }
    >
      <div aria-live="polite">
        {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      </div>
      {list.length === 0 ? (
        <p>{t('reminders.noneToPropose')}</p>
      ) : (
        <ul className="stack">
          {list.map((p) => (
            <li key={p.proposalId}>
              <Checkbox
                label={t(`reminders.proposal.${p.kind}`, {
                  pet: petNames[p.petId] ?? '',
                  destination,
                })}
                hint={p.created ? t('reminders.alreadyCreated') : dueText(p)}
                disabled={p.created}
                checked={p.created ? true : selected.has(p.proposalId)}
                onChange={(e) => {
                  toggle(p.proposalId, e.target.checked);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
