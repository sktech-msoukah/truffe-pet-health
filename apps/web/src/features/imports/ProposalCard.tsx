// One proposal of the review [US-047] [US-048] [FR-130] [FR-136] [FR-138] [FR-139] [FR-141] [FR-142] [FR-143] (CL-17,
// CL-19, CL-21, CL-22): the record type and date, the fields (`FieldRow`), the duplicate choice, the vet contact match,
// "Not saved, to review", accept / reject / undo. "Accept" stays disabled while a flagged field is neither checked nor
// edited (the server refuses it too, 409 ACKNOWLEDGEMENT_REQUIRED). Every change goes through `onPatch` (autosave).
import { useId, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Checkbox } from '../../components/ui/index.ts';
import type { SourceRef } from '@truffe-pet-health/shared/api/imports';
import type { ProposalPatch, ProposalView } from './api.ts';
import { FieldRow } from './FieldRow.tsx';
import { ReportProblemDialog } from './ReportProblemDialog.tsx';
import { proposalDate, unacknowledgedFields } from './reviewHelpers.ts';
import '../../styles/imports-review.css';

export interface ProposalCardProps {
  proposal: ProposalView;
  fileNumberOf: (fileId: string) => number;
  /** Display name of a contact of the account (matched vet), when known. */
  contactName: (contactId: string) => string | undefined;
  /** `proposalId:field` of the roving row that is in the Tab order. */
  activeRowKey: string | null;
  onRowFocus: (key: string) => void;
  /** `proposalId:field` of the field whose source is shown on the document. */
  selectedKey: string | null;
  onShowSource: (key: string, source: SourceRef) => void;
  /** Queues `patch` (autosave); `immediate` sends it now (decisions, checks), edits are merged and debounced. */
  onPatch: (proposal: ProposalView, patch: ProposalPatch, immediate: boolean) => void;
  disabled?: boolean;
  /** Import of the proposal: enables the "Report a problem" action of each field (CL-18). */
  importId?: string | undefined;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

const DUPLICATE_ACTIONS = ['skip', 'add', 'merge'] as const;

export function ProposalCard({
  proposal,
  fileNumberOf,
  contactName,
  activeRowKey,
  onRowFocus,
  selectedKey,
  onShowSource,
  onPatch,
  disabled = false,
  importId,
}: ProposalCardProps): ReactElement {
  const { t } = useTranslation('imports');
  const tt = t as unknown as Translate;
  const id = useId();
  const type = tt(`recordType.${proposal.recordType}`);
  const date = proposalDate(proposal);
  const title = date ? tt('review.proposalLabel', { type, date }) : type;
  const flagged = unacknowledgedFields(proposal);
  const issues = proposal.validationIssues ?? [];
  const canAccept = flagged.length === 0 && proposal.canAccept !== false && issues.length === 0;
  const duplicateAction = proposal.duplicateAction ?? 'skip';
  const vet = proposal.vetMatch;
  const [report, setReport] = useState<{ field: string; label: string } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const vetLabel = proposal.fields.clinicName?.value ?? proposal.fields.vetName?.value ?? '';

  return (
    <article
      className="imports-proposal"
      aria-labelledby={`${id}-title`}
      data-decision={proposal.decision}
    >
      <header className="imports-proposal__head">
        <h3 id={`${id}-title`} className="imports-proposal__title">
          {title}
        </h3>
        <p className="imports-proposal__status">
          {proposal.decision === 'accepted'
            ? t('decision.acceptedBadge')
            : proposal.decision === 'rejected'
              ? t('decision.rejectedBadge')
              : t('decision.undecided')}
          {' · '}
          {t('notSaved')}
        </p>
      </header>

      <ul className="imports-proposal__fields">
        {Object.entries(proposal.fields).map(([name, field]) => {
          const key = `${proposal.proposalId}:${name}`;
          const issue = issues.find((i) => i.path.includes(name));
          return (
            <FieldRow
              key={name}
              name={name}
              field={field}
              tabbable={activeRowKey === key}
              onRowFocus={() => {
                onRowFocus(key);
              }}
              selected={selectedKey === key}
              fileNumberOf={fileNumberOf}
              onShowSource={(source) => {
                onShowSource(key, source);
              }}
              onAcknowledge={(field, checked) => {
                onPatch(
                  proposal,
                  checked ? { acknowledge: [field] } : { unacknowledge: [field] },
                  true,
                );
              }}
              onEdit={(field, value) => {
                onPatch(proposal, { edits: { [field]: value } }, true);
              }}
              issueCode={issue?.code}
              disabled={disabled}
              onReport={
                importId
                  ? (field, label) => {
                      setReport({ field, label });
                      setReportOpen(true);
                    }
                  : undefined
              }
            />
          );
        })}
      </ul>

      {issues.length > 0 ? <Alert tone="danger">{t('decision.validationFailed')}</Alert> : null}

      {proposal.duplicateOf ? (
        <fieldset className="imports-proposal__duplicate" disabled={disabled}>
          <legend>{t('duplicate.badge')}</legend>
          <p>{t('duplicate.body')}</p>
          <div className="imports-proposal__choices">
            {DUPLICATE_ACTIONS.map((action) => (
              <label key={action} className="imports-choice">
                <input
                  type="radio"
                  name={`${id}-duplicate`}
                  value={action}
                  checked={duplicateAction === action}
                  onChange={() => {
                    onPatch(proposal, { duplicateAction: action }, true);
                  }}
                />
                <span>{t(`duplicate.${action}`)}</span>
              </label>
            ))}
          </div>
          {duplicateAction === 'merge' ? <p>{t('duplicate.mergeHint')}</p> : null}
        </fieldset>
      ) : null}

      {vet?.kind === 'match' && vet.contactIds?.[0] ? (
        <p className="imports-proposal__vet">
          {t('vet.matched', { name: contactName(vet.contactIds[0]) ?? vetLabel })}
        </p>
      ) : null}
      {vet?.kind === 'candidates' && vet.contactIds ? (
        <fieldset className="imports-proposal__vet" disabled={disabled}>
          <legend>{`${t('vet.choose')}: ${t('reviewScreen.vetCandidates')}`}</legend>
          <div className="imports-proposal__choices">
            {vet.contactIds.map((contactId) => (
              <label key={contactId} className="imports-choice">
                <input
                  type="radio"
                  name={`${id}-vet`}
                  checked={vet.chosenContactId === contactId}
                  onChange={() => {
                    onPatch(proposal, { vetContact: { chosenContactId: contactId } }, true);
                  }}
                />
                <span>{contactName(contactId) ?? contactId}</span>
              </label>
            ))}
            <label className="imports-choice">
              <input
                type="radio"
                name={`${id}-vet`}
                checked={vet.chosenContactId === null}
                onChange={() => {
                  onPatch(proposal, { vetContact: { chosenContactId: null } }, true);
                }}
              />
              <span>{t('vet.chooseNone')}</span>
            </label>
          </div>
        </fieldset>
      ) : null}
      {vet?.kind === 'none' && vetLabel ? (
        <Checkbox
          label={t('vet.addNew', { name: vetLabel })}
          checked={vet.createContact === true}
          disabled={disabled}
          onChange={(event) => {
            onPatch(proposal, { vetContact: { createContact: event.target.checked } }, true);
          }}
        />
      ) : null}

      {flagged.length > 0 && proposal.decision !== 'accepted' ? (
        <p className="imports-proposal__hint">{t('decision.acknowledgementRequired')}</p>
      ) : null}

      <div className="imports-proposal__actions">
        {proposal.decision === 'undecided' ? (
          <>
            <Button
              disabled={disabled || !canAccept}
              aria-label={`${t('decision.accept')}: ${title}`}
              onClick={() => {
                onPatch(proposal, { decision: 'accepted' }, true);
              }}
            >
              {t('decision.accept')}
            </Button>
            <Button
              variant="secondary"
              disabled={disabled}
              aria-label={`${t('decision.reject')}: ${title}`}
              onClick={() => {
                onPatch(proposal, { decision: 'rejected' }, true);
              }}
            >
              {t('decision.reject')}
            </Button>
          </>
        ) : (
          <Button
            variant="secondary"
            disabled={disabled}
            aria-label={`${t('decision.undo')}: ${title}`}
            onClick={() => {
              onPatch(proposal, { decision: 'undecided' }, true);
            }}
          >
            {t('decision.undo')}
          </Button>
        )}
      </div>
      {importId && report ? (
        <ReportProblemDialog
          open={reportOpen}
          onClose={() => {
            setReportOpen(false);
          }}
          importId={importId}
          proposalId={proposal.proposalId}
          field={report.field}
          fieldLabel={report.label}
        />
      ) : null}
    </article>
  );
}
