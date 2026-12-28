// One proposed field of a proposal card [US-047] [US-048] [FR-130] [FR-136] [FR-138] [FR-143] (CL-17, CL-19): value,
// confidence badge, "Not found" / "Not readable" flags, "Checked" toggle, inline edit, source links and the
// "Edited by you" mark. A row is one stop of the roving focus (`data-roving-row`): Enter edits, Space toggles Checked
// (the container moves between rows with the arrow keys). Values are user-visible data: rendered, never interpreted.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  CheckToggle,
  ConfidenceBadge,
  FieldFlag,
  TextField,
  UserText,
} from '../../components/ui/index.ts';
import type { ProposalField, SourceRef } from '@truffe-pet-health/shared/api/imports';
import '../../styles/imports-review.css';

export interface FieldRowProps {
  name: string;
  field: ProposalField;
  /** Roving focus: only the active row is in the Tab order. */
  tabbable: boolean;
  onRowFocus: () => void;
  /** The source the user selected for this field is the one shown on the document pane. */
  selected: boolean;
  fileNumberOf: (fileId: string) => number;
  onShowSource: (source: SourceRef) => void;
  onAcknowledge: (name: string, checked: boolean) => void;
  /** `null` clears the value. */
  onEdit: (name: string, value: string | null) => void;
  /** Code of the validation issue on this field (CL-20), when the server refused it. */
  issueCode?: string | undefined;
  /** Locks the controls while a proposal is being saved by a bulk action. */
  disabled?: boolean;
  /** Shows the "Report a problem" action (CL-18); the caller opens `ReportProblemDialog`. */
  onReport?: ((name: string, label: string) => void) | undefined;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function FieldRow({
  name,
  field,
  tabbable,
  onRowFocus,
  selected,
  fileNumberOf,
  onShowSource,
  onAcknowledge,
  onEdit,
  issueCode,
  disabled = false,
  onReport,
}: FieldRowProps): ReactElement {
  const { t, i18n } = useTranslation('imports');
  const tt = t as unknown as Translate;
  const { t: tf } = useTranslation('feedback');
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const label = i18n.exists(`imports:field.${name}`) ? tt(`field.${name}`) : name;
  const needsCheck = field.requiresAck && !field.acknowledged;
  const editLabel = tt('decision.editField', { field: label });
  const checkLabel = tt('decision.checkField', { field: label });
  const sourceText = (source: SourceRef): string =>
    tt('source.link', { file: fileNumberOf(source.fileId), page: source.page });

  // Focus goes back to the row when the editor closes (keyboard users keep their place).
  useEffect(() => {
    if (wasEditing.current && !editing) row.current?.focus();
    if (editing) input.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function startEdit(): void {
    if (disabled) return;
    setDraft(field.value ?? '');
    setEditing(true);
  }

  function commit(): void {
    const next = draft.trim();
    if (next !== (field.value ?? '')) onEdit(name, next === '' ? null : next);
    setEditing(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLLIElement>): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      startEdit();
    } else if (event.key === ' ' && field.requiresAck && !disabled) {
      event.preventDefault();
      onAcknowledge(name, !field.acknowledged);
    }
  }

  const sources = field.sources;
  return (
    // A roving-focus stop: the row itself takes the focus, Enter and Space act on it (see the keyboard hint).
    /* eslint-disable jsx-a11y/no-noninteractive-element-interactions */
    <li
      ref={row}
      className="imports-field"
      data-roving-row=""
      data-field={name}
      data-selected={selected || undefined}
      data-flagged={needsCheck || undefined}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={tabbable ? 0 : -1}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-value`}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onRowFocus();
      }}
      onKeyDown={onKeyDown}
    >
      <span id={`${id}-name`} className="imports-field__name">
        {label}
      </span>
      {editing ? (
        <form
          className="imports-field__edit"
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setEditing(false);
            }
          }}
        >
          <TextField
            ref={input}
            label={editLabel}
            value={draft}
            maxLength={500}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
          <div className="imports-field__edit-actions">
            <Button type="submit">{t('decision.saveEdit')}</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setEditing(false);
              }}
            >
              {t('decision.cancelEdit')}
            </Button>
          </div>
        </form>
      ) : (
        <div id={`${id}-value`} className="imports-field__value">
          {field.status === 'found' ? (
            field.value ? (
              <UserText className="imports-field__text">{field.value}</UserText>
            ) : (
              <span className="imports-field__empty">{t('value.empty')}</span>
            )
          ) : (
            <FieldFlag
              kind={field.status === 'not_found' ? 'not_found' : 'not_readable'}
              label={field.status === 'not_found' ? t('value.notFound') : t('value.notReadable')}
            />
          )}
          {field.confidence && field.status === 'found' ? (
            <ConfidenceBadge
              level={field.confidence}
              label={tt(`confidence.${field.confidence}`)}
            />
          ) : null}
          {needsCheck && field.status === 'found' ? (
            <FieldFlag kind="check" label={t('decision.needsCheck')} />
          ) : null}
          {field.edited ? (
            <span className="imports-field__edited">{t('reviewScreen.editedByUser')}</span>
          ) : null}
          {issueCode ? (
            <p className="imports-field__issue" role="alert">
              {t('reviewScreen.issueFor', { field: label })}
            </p>
          ) : null}
        </div>
      )}
      {editing ? null : (
        <div className="imports-field__tools">
          {field.requiresAck ? (
            <CheckToggle
              pressed={field.acknowledged}
              disabled={disabled}
              label={checkLabel}
              onPressedChange={(pressed) => {
                onAcknowledge(name, pressed);
              }}
            />
          ) : null}
          <Button variant="ghost" disabled={disabled} aria-label={editLabel} onClick={startEdit}>
            {t('decision.edit')}
          </Button>
          {onReport ? (
            <Button
              variant="ghost"
              aria-label={tf('report.actionFor', { field: label })}
              onClick={() => {
                onReport(name, label);
              }}
            >
              {tf('report.action')}
            </Button>
          ) : null}
          {sources.length > 0 ? (
            sources.map((source, index) => (
              <Button
                key={`${source.fileId}-${String(source.page)}-${String(index)}`}
                variant="ghost"
                aria-label={`${t('source.show')}: ${sourceText(source)}`}
                onClick={() => {
                  onShowSource(source);
                }}
              >
                {sourceText(source)}
              </Button>
            ))
          ) : (
            <span className="imports-field__nosource">{t('source.locationUnavailable')}</span>
          )}
        </div>
      )}
    </li>
    /* eslint-enable jsx-a11y/no-noninteractive-element-interactions */
  );
}
