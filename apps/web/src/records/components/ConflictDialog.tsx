// Conflict dialog of every record edit form [US-030] [FR-213] (CL-15): "This record changed on another device", the
// fields that differ (mine vs current), "Reload" (discard my changes) and "Overwrite" (resend with the current version).
// The form keeps the draft until the user chooses. Values are displayed only, never interpreted (FR-079).
import { useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, UserText } from '../../components/ui/index.ts';

type Fields = Readonly<Record<string, unknown>>;

/** Keys that never show as a difference (computed or bookkeeping fields). */
const IGNORED = new Set([
  'category',
  'version',
  'updatedAt',
  'createdAt',
  'origin',
  'documents',
  'linkedReminders',
  'warnings',
  'course',
  'recordId',
  'petId',
  'countsForTravel',
]);

export interface FieldDifference {
  key: string;
  mine: unknown;
  current: unknown;
}

function sameValue(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(a === '' ? null : (a ?? null)) === JSON.stringify(b === '' ? null : (b ?? null))
  );
}

/** Fields present in `mine` whose value differs from `current` (a missing field equals null). */
export function diffFields(mine: Fields, current: Fields): FieldDifference[] {
  const out: FieldDifference[] = [];
  for (const key of Object.keys(mine)) {
    if (IGNORED.has(key)) continue;
    if (!sameValue(mine[key], current[key]))
      out.push({ key, mine: mine[key], current: current[key] });
  }
  return out;
}

function show(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(show).join(', ');
  return JSON.stringify(value);
}

export interface ConflictDialogProps {
  open: boolean;
  /** My draft, as the patch body or the form values (keys = record field names). */
  mine: Fields;
  /** The current record on the server (`details.current` of the 409, or the refetched record). */
  current: Fields;
  /** Discard my changes and show the current record. */
  onReload: () => void;
  /** Resend my changes with the current version. */
  onOverwrite: () => void;
  /** While the overwrite is sent. */
  busy?: boolean;
  /** Label of a field key; default: the record field labels (`records:detail.field.*`). */
  fieldLabel?: (key: string) => string;
}

/** Escape does not choose for the user: the dialog stays until "Reload" or "Overwrite". */
export function ConflictDialog({
  open,
  mine,
  current,
  onReload,
  onOverwrite,
  busy = false,
  fieldLabel,
}: ConflictDialogProps): ReactElement {
  const { t, i18n } = useTranslation('records');
  const reloadRef = useRef<HTMLButtonElement>(null);
  const differences = diffFields(mine, current);
  const label = (key: string): string =>
    fieldLabel
      ? fieldLabel(key)
      : i18n.exists(`records:detail.field.${key}`)
        ? (t as unknown as (k: string) => string)(`detail.field.${key}`)
        : key;
  const empty = t('conflict.empty');
  return (
    <Dialog
      open={open}
      onClose={() => undefined}
      busy={busy}
      title={t('conflict.title')}
      description={t('conflict.body')}
      initialFocusRef={reloadRef}
      className="records-conflict"
      actions={
        <>
          <Button ref={reloadRef} variant="secondary" disabled={busy} onClick={onReload}>
            {t('conflict.reload')}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            loadingLabel={t('form.saving')}
            onClick={onOverwrite}
          >
            {t('conflict.overwrite')}
          </Button>
        </>
      }
    >
      <p className="records-conflict__hints">
        {t('conflict.reloadHint')} {t('conflict.overwriteHint')}
      </p>
      {differences.length > 0 ? (
        <table className="records-conflict__table">
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">{t('conflict.fields')}</span>
              </th>
              <th scope="col">{t('conflict.mine')}</th>
              <th scope="col">{t('conflict.current')}</th>
            </tr>
          </thead>
          <tbody>
            {differences.map((d) => (
              <tr key={d.key}>
                <th scope="row">{label(d.key)}</th>
                <td>
                  <UserText>{show(d.mine) || empty}</UserText>
                </td>
                <td>
                  <UserText>{show(d.current) || empty}</UserText>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </Dialog>
  );
}
