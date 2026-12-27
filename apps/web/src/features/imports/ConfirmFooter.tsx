// Confirmation footer of the review [US-047] [US-048] [FR-139] [FR-143] [FR-144] [FR-214] (CL-19, CL-23, CL-24): DISC-1,
// the DISC-3 tick box, the "keep originals" toggle, "N proposals left to review", "Accept all remaining" (only when the
// server says it is allowed), the save button (disabled until DISC-3 is ticked and every proposal is decided), the
// autosave status ("Saving…" / "Saved"), the 202 progress and the storage refusal that offers to save without the
// originals. The tick box state is local to the page and never stored.
import { useId, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Checkbox } from '../../components/ui/index.ts';
import '../../styles/imports-review.css';

export type ConfirmError = 'storage' | 'petMissing' | 'failed';

export interface ConfirmFooterProps {
  /** Translated text of the save button ("Save to Rex’s record"). */
  saveLabel: string;
  undecided: number;
  /** The server says every proposal is decided, groups assigned and mismatches resolved. */
  canConfirm: boolean;
  /** A group is still without a pet, or a mismatch is unresolved: shown as the reason the button is off. */
  groupsBlocked: boolean;
  mismatchBlocked: boolean;
  canAcceptAll: boolean;
  acceptingAll: boolean;
  onAcceptAll: () => void;
  keepOriginals: boolean;
  onKeepOriginalsChange: (keep: boolean) => void;
  confirming: boolean;
  progress?: { done?: number | undefined; total?: number | undefined } | undefined;
  error?: ConfirmError | undefined;
  /** Storage refusal: turns "keep originals" off and saves again. */
  onSaveWithoutOriginals: () => void;
  /** `disc3: true` is only sent after the box is ticked. */
  onConfirm: () => void;
  autosave: 'idle' | 'saving' | 'saved';
  autosaveFailed: boolean;
}

export function ConfirmFooter({
  saveLabel,
  undecided,
  canConfirm,
  groupsBlocked,
  mismatchBlocked,
  canAcceptAll,
  acceptingAll,
  onAcceptAll,
  keepOriginals,
  onKeepOriginalsChange,
  confirming,
  progress,
  error,
  onSaveWithoutOriginals,
  onConfirm,
  autosave,
  autosaveFailed,
}: ConfirmFooterProps): ReactElement {
  const { t } = useTranslation(['imports', 'legal']);
  const hintId = useId();
  const [disc3, setDisc3] = useState(false);
  const blocked = !canConfirm || undecided > 0 || groupsBlocked || mismatchBlocked;
  const hints: string[] = [];
  if (undecided > 0) hints.push(t('imports:decision.remaining', { count: undecided }));
  else if (!canConfirm && !groupsBlocked && !mismatchBlocked)
    hints.push(t('imports:confirm.incomplete'));
  if (groupsBlocked) hints.push(t('imports:group.assignRequired'));
  if (mismatchBlocked) hints.push(t('imports:mismatch.blocking'));
  if (!disc3) hints.push(t('imports:confirm.disc3Required'));

  return (
    <section className="imports-confirm" aria-labelledby={`${hintId}-title`}>
      <h2 id={`${hintId}-title`} className="imports-confirm__title">
        {t('imports:confirm.title')}
      </h2>
      <p className="imports-confirm__disc1">{t('legal:disc1')}</p>

      <p className="imports-confirm__status" role="status" aria-live="polite">
        {autosave === 'saving'
          ? t('imports:saving')
          : autosave === 'saved'
            ? t('imports:saved')
            : ''}
      </p>
      {autosaveFailed ? <Alert tone="danger">{t('imports:saveFailed')}</Alert> : null}

      {canAcceptAll && undecided > 0 ? (
        <Button
          variant="secondary"
          loading={acceptingAll}
          loadingLabel={t('imports:saving')}
          onClick={onAcceptAll}
        >
          {t('imports:decision.acceptAllRemaining')}
        </Button>
      ) : null}

      <Checkbox
        label={t('imports:confirm.keepOriginals')}
        hint={t('imports:confirm.keepOriginalsHint')}
        checked={keepOriginals}
        disabled={confirming}
        onChange={(event) => {
          onKeepOriginalsChange(event.target.checked);
        }}
      />
      <Checkbox
        label={t('imports:confirm.disc3')}
        checked={disc3}
        disabled={confirming}
        onChange={(event) => {
          setDisc3(event.target.checked);
        }}
      />

      {error === 'storage' ? (
        <Alert tone="warning">
          <p>{t('imports:confirm.storageFull')}</p>
          <Button variant="secondary" onClick={onSaveWithoutOriginals}>
            {t('imports:reviewScreen.saveWithoutOriginals')}
          </Button>
        </Alert>
      ) : null}
      {error === 'petMissing' ? (
        <Alert tone="danger">{t('imports:confirm.petMissing')}</Alert>
      ) : null}
      {error === 'failed' ? <Alert tone="danger">{t('imports:confirm.failed')}</Alert> : null}

      {confirming ? (
        <p className="imports-confirm__progress" role="status" aria-live="polite">
          {progress?.total !== undefined
            ? t('imports:reviewScreen.progress', {
                done: progress.done ?? 0,
                total: progress.total,
              })
            : t('imports:confirm.working')}
        </p>
      ) : null}

      <div id={hintId} className="imports-confirm__reasons">
        {hints.map((hint) => (
          <p key={hint}>{hint}</p>
        ))}
      </div>
      <Button
        disabled={!disc3 || blocked}
        loading={confirming}
        loadingLabel={t('imports:confirm.working')}
        aria-describedby={hints.length > 0 ? hintId : undefined}
        onClick={() => {
          if (disc3 && !blocked) onConfirm();
        }}
      >
        {saveLabel}
      </Button>
    </section>
  );
}
