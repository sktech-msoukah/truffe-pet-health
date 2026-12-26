// Quick actions of one dashboard item [US-018] [FR-043] (CL-17): reminders (Done, Snooze, Open), doses (Given, Skipped,
// Open course) and appointments to confirm (Yes, No, Open). Every write goes through the existing 004/005 hooks.
import { type DashboardItem } from '@truffe-pet-health/shared/api/dashboard';
import { RecordViewSchema } from '@truffe-pet-health/shared/api/records';
import { type DoneResult } from '@truffe-pet-health/shared/api/reminders';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { apiRequest } from '../../api/client.ts';
import { dashboardKeys } from '../../api/dashboard.ts';
import { recordKeys, useCancelAppointment } from '../../api/records.ts';
import {
  reminderErrorState,
  useDoneOccurrence,
  useIdempotencyKey,
  useSkipOccurrence,
  useSnoozeOccurrence,
} from '../../api/reminders.ts';
import { SnoozeMenu } from '../../calendar/components/SnoozeMenu.tsx';
import { Button } from '../../components/ui/index.ts';

export interface ActionOutcome {
  /** Translated, polite announcement. */
  message: string;
  /** Prefill of the health record offered after "Done" on a vaccination or an antiparasitic. */
  offer?: NonNullable<DoneResult['recordPrefill']> | undefined;
}

export interface QuickActionsProps {
  item: DashboardItem;
  /** Called after a successful write, before the dashboard refetch settles. */
  onSuccess: (item: DashboardItem, outcome: ActionOutcome) => void;
  onFailure: (message: string) => void;
}

export function openPathOf(item: DashboardItem): string {
  if (item.kind !== 'reminder' && item.recordId) {
    return `/app/pets/${encodeURIComponent(item.petId)}/records/${encodeURIComponent(item.recordId)}`;
  }
  if (item.occurrenceId) return `/app/calendar?occurrence=${encodeURIComponent(item.occurrenceId)}`;
  return '/app/calendar';
}

export function QuickActions({ item, onSuccess, onFailure }: QuickActionsProps): ReactElement {
  const { t } = useTranslation('dashboard');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const key = useIdempotencyKey();
  const done = useDoneOccurrence();
  const skip = useSkipOccurrence();
  const snooze = useSnoozeOccurrence();
  const cancelAppointment = useCancelAppointment();
  const [cancelling, setCancelling] = useState(false);
  const busy =
    done.isPending ||
    skip.isPending ||
    snooze.isPending ||
    cancelAppointment.isPending ||
    cancelling;
  const version = item.projected ? 0 : (item.version ?? 0);
  const has = (action: DashboardItem['actions'][number]): boolean => item.actions.includes(action);

  const fail = (error: unknown): void => {
    const state = reminderErrorState(error);
    // A conflict means the item changed elsewhere: the page refetches, the message says so.
    onFailure(
      state.kind === 'version_conflict' || state.kind === 'read_only' || state.kind === 'not_found'
        ? t('actions.conflict')
        : t('actions.failed'),
    );
    void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  };
  const succeed = (outcome: ActionOutcome): void => {
    onSuccess(item, outcome);
    void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  };
  const occurrenceId = item.occurrenceId;

  const markDone = (successKey: 'doneSuccess' | 'givenSuccess'): void => {
    if (!occurrenceId) return;
    done.mutate(
      { occurrenceId, idempotencyKey: key.current() },
      {
        onSuccess: (result) => {
          key.renew();
          succeed({
            message: t(`actions.${successKey}`),
            offer: result.recordPrefill ?? undefined,
          });
        },
        onError: fail,
      },
    );
  };
  const markSkipped = (): void => {
    if (!occurrenceId) return;
    skip.mutate(
      { occurrenceId, version },
      {
        onSuccess: () => {
          succeed({ message: t('actions.skippedSuccess') });
        },
        onError: fail,
      },
    );
  };
  const cancel = async (): Promise<void> => {
    if (!item.recordId) return;
    const { petId, recordId } = item;
    setCancelling(true);
    try {
      // The dashboard item carries the occurrence version; the record action needs the record version.
      const record = await queryClient.fetchQuery({
        queryKey: recordKeys.detail(petId, recordId),
        queryFn: ({ signal }) =>
          apiRequest(
            `/v1/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(recordId)}`,
            { schema: RecordViewSchema, signal },
          ),
        staleTime: 0,
      });
      await cancelAppointment.mutateAsync({ petId, recordId, version: record.version });
      succeed({ message: t('actions.appointmentCancelled') });
    } catch (error) {
      fail(error);
    } finally {
      setCancelling(false);
    }
  };
  const open = (): void => {
    void navigate(openPathOf(item));
  };

  return (
    <div
      role="group"
      aria-label={t('actions.label', { title: item.title })}
      className="dashboard-actions"
    >
      {has('done') ? (
        <Button
          disabled={busy}
          onClick={() => {
            markDone('doneSuccess');
          }}
        >
          {t('actions.done')}
        </Button>
      ) : null}
      {has('given') ? (
        <Button
          disabled={busy}
          onClick={() => {
            markDone('givenSuccess');
          }}
        >
          {t('actions.given')}
        </Button>
      ) : null}
      {has('skipped') ? (
        <Button variant="secondary" disabled={busy} onClick={markSkipped}>
          {t('actions.skipped')}
        </Button>
      ) : null}
      {has('complete_appointment') && item.recordId ? (
        <Button
          disabled={busy}
          onClick={() => {
            void navigate(
              `/app/pets/${encodeURIComponent(item.petId)}/records/${encodeURIComponent(item.recordId ?? '')}`,
              { state: { completeAppointment: true } },
            );
          }}
        >
          {t('actions.yes')}
        </Button>
      ) : null}
      {has('cancel_appointment') && item.recordId ? (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            void cancel();
          }}
        >
          {t('actions.no')}
        </Button>
      ) : null}
      {has('snooze') && occurrenceId ? (
        <SnoozeMenu
          label={t('actions.snooze')}
          onSnooze={(input) => {
            snooze.mutate(
              { occurrenceId, version, snooze: input },
              {
                onSuccess: () => {
                  succeed({ message: t('actions.snoozeSuccess') });
                },
                onError: fail,
              },
            );
          }}
        />
      ) : null}
      {has('open') ? (
        <Button variant="secondary" onClick={open}>
          {t('actions.open')}
        </Button>
      ) : null}
      {has('open_course') ? (
        <Button variant="secondary" onClick={open}>
          {t('actions.openCourse')}
        </Button>
      ) : null}
    </div>
  );
}
