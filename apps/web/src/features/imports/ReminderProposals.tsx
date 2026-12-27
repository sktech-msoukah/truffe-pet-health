// Reminder proposals of a confirmed import [US-049] [FR-146] [FR-147] [FR-123] (CL-26): booster, dose and recurrence
// reminders derived from the records the user saved. Nothing is created unless the user accepts it; "Edit then
// accept" changes the title, the due date and the lead times first; an `update` proposal says which reminder moves
// from which date to which date. Loading, empty, error and decided states are all explicit.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import { Alert, Button, Skeleton, TextField, UserText } from '../../components/ui/index.ts';
import '../../styles/import-reminders.css';
import { importErrorState, type ReminderProposalView } from './api.ts';
import { useDecideReminderProposal, useReminderProposals } from './hooks.ts';

const DATE_SHAPE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MAX_TITLE = 120;
const MAX_LEAD_DAYS = 5;

function isRealDate(value: string): boolean {
  if (!DATE_SHAPE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** "7, 1" to [7, 1]; `null` when a part is not a whole number of days (0 to 365) or there are too many. */
function parseLeadDays(value: string): number[] | null {
  const parts = value
    .split(/[\s,;]+/)
    .map((p) => p.trim())
    .filter((p) => p !== '');
  if (parts.length > MAX_LEAD_DAYS) return null;
  const days: number[] = [];
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 365) return null;
    days.push(n);
  }
  return days;
}

interface CardProps {
  importId: string;
  proposal: ReminderProposalView;
}

function ProposalCard({ importId, proposal }: CardProps): ReactElement {
  const { t } = useTranslation('imports');
  const format = useUserFormat();
  const decide = useDecideReminderProposal();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(proposal.title);
  const [dueDate, setDueDate] = useState(proposal.dueDate);
  const [lead, setLead] = useState(proposal.leadDays.join(', '));
  const [errors, setErrors] = useState<{ title?: string; dueDate?: string; lead?: string }>({});
  const [failed, setFailed] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const titleId = `reminder-proposal-${proposal.reminderProposalId}`;
  const decided = proposal.decision !== 'undecided';

  // After a decision the buttons are gone: the result message takes the focus (never lost).
  useEffect(() => {
    if (decided) result.current?.focus();
  }, [decided]);

  const leadText = proposal.leadDays.map((d) => t('reminders.leadDay', { count: d })).join(', ');

  function send(
    decision: 'accepted' | 'declined',
    edits?: { title: string; dueDate: string; leadDays: number[] },
  ): void {
    setFailed(false);
    decide.mutate(
      {
        importId,
        reminderProposalId: proposal.reminderProposalId,
        body: edits ? { decision, edits } : { decision },
      },
      {
        onError: (error) => {
          importErrorState(error);
          setFailed(true);
        },
      },
    );
  }

  function acceptEdited(): void {
    const next: typeof errors = {};
    const trimmed = title.trim();
    if (trimmed === '' || trimmed.length > MAX_TITLE) next.title = t('reminders.errorTitle');
    if (!isRealDate(dueDate)) next.dueDate = t('reminders.errorDate');
    const days = parseLeadDays(lead);
    if (days === null) next.lead = t('reminders.errorLead', { max: MAX_LEAD_DAYS });
    setErrors(next);
    if (Object.keys(next).length > 0 || days === null) return;
    send('accepted', { title: trimmed, dueDate, leadDays: days });
  }

  const message =
    proposal.decision === 'accepted'
      ? t(proposal.action === 'update' ? 'reminders.updated' : 'reminders.accepted')
      : proposal.decision === 'declined'
        ? t('reminders.declined')
        : '';

  return (
    <li className="import-reminder" aria-labelledby={titleId} data-decision={proposal.decision}>
      <p className="import-reminder__kind">{t(`reminders.kind.${proposal.kind}`)}</p>
      <h2 id={titleId} className="import-reminder__title">
        <UserText>{proposal.title}</UserText>
      </h2>
      {proposal.action === 'update' && proposal.existing ? (
        <p className="import-reminder__update">
          {t('reminders.action.update', {
            title: proposal.existing.title,
            oldDate: format.formatDate(proposal.existing.dueDate),
            newDate: format.formatDate(proposal.dueDate),
          })}
        </p>
      ) : (
        <p>{t('reminders.action.create')}</p>
      )}
      <p>{t('reminders.dueDate', { date: format.formatDate(proposal.dueDate) })}</p>
      {proposal.leadDays.length > 0 ? <p>{t('reminders.leadDays', { days: leadText })}</p> : null}

      {decided ? (
        <p
          ref={result}
          tabIndex={-1}
          role="status"
          className="import-reminder__result"
          data-testid="reminder-result"
        >
          {message}
        </p>
      ) : editing ? (
        <form
          className="import-reminder__form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            acceptEdited();
          }}
        >
          <TextField
            label={t('reminders.fieldTitle')}
            value={title}
            maxLength={MAX_TITLE}
            error={errors.title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
          <TextField
            type="date"
            label={t('reminders.fieldDueDate')}
            value={dueDate}
            error={errors.dueDate}
            onChange={(e) => {
              setDueDate(e.target.value);
            }}
          />
          <TextField
            label={t('reminders.fieldLeadDays')}
            inputMode="numeric"
            value={lead}
            error={errors.lead}
            onChange={(e) => {
              setLead(e.target.value);
            }}
          />
          <div className="import-reminder__actions">
            <Button
              type="submit"
              loading={decide.isPending}
              loadingLabel={t('saving')}
              disabled={decide.isPending}
            >
              {t('reminders.accept')}
            </Button>
            <Button
              variant="ghost"
              disabled={decide.isPending}
              onClick={() => {
                setEditing(false);
                setErrors({});
                setTimeout(() => editButton.current?.focus(), 0);
              }}
            >
              {t('reminders.cancelEdit')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="import-reminder__actions">
          <Button
            loading={decide.isPending && decide.variables.body.decision === 'accepted'}
            loadingLabel={t('saving')}
            disabled={decide.isPending}
            aria-label={`${t('reminders.accept')}: ${proposal.title}`}
            onClick={() => {
              send('accepted');
            }}
          >
            {t('reminders.accept')}
          </Button>
          <Button
            ref={editButton}
            variant="secondary"
            disabled={decide.isPending}
            aria-label={`${t('reminders.edit')}: ${proposal.title}`}
            onClick={() => {
              setEditing(true);
            }}
          >
            {t('reminders.edit')}
          </Button>
          <Button
            variant="ghost"
            disabled={decide.isPending}
            aria-label={`${t('reminders.decline')}: ${proposal.title}`}
            onClick={() => {
              send('declined');
            }}
          >
            {t('reminders.decline')}
          </Button>
        </div>
      )}
      {failed ? <Alert tone="danger">{t('reminders.failed')}</Alert> : null}
    </li>
  );
}

/** `/app/imports/:importId/reminders` [US-049] [FR-146]. */
export function ReminderProposals(): ReactElement {
  const { t } = useTranslation('imports');
  const { importId = '' } = useParams();
  const query = useReminderProposals(importId);
  const items = query.data?.items ?? [];
  const undecided = items.filter((p) => p.decision === 'undecided').length;

  let content: ReactElement;
  if (query.isPending) {
    content = <Skeleton size="list" count={2} label={t('loading')} />;
  } else if (query.isError) {
    content = (
      <Alert tone="danger" title={t('error')}>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('retryLoad')}
        </Button>
      </Alert>
    );
  } else if (items.length === 0) {
    content = (
      <section className="import-reminders__empty" aria-labelledby="import-reminders-empty">
        <h2 id="import-reminders-empty">{t('reminders.empty.title')}</h2>
        <p>{t('reminders.empty.body')}</p>
        <Link to="/app/imports" className="ui-button ui-button--secondary">
          {t('actions.backToList')}
        </Link>
      </section>
    );
  } else {
    content = (
      <>
        <ul className="import-reminders__list" aria-label={t('reminders.title')}>
          {items.map((proposal) => (
            <ProposalCard
              key={proposal.reminderProposalId}
              importId={importId}
              proposal={proposal}
            />
          ))}
        </ul>
        <p className="import-reminders__done">
          <Link
            to="/app/imports"
            className={`ui-button ui-button--${undecided === 0 ? 'primary' : 'secondary'}`}
          >
            {undecided === 0 ? t('reminders.done') : t('reminders.skipAll')}
          </Link>
        </p>
      </>
    );
  }

  return (
    <section className="page import-reminders" aria-busy={query.isPending || undefined}>
      <PageHeading>{t('reminders.title')}</PageHeading>
      <p>{t('reminders.intro')}</p>
      {content}
    </section>
  );
}
