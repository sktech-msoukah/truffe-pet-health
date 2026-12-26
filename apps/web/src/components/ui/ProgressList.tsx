import type { ReactElement } from 'react';

export type ProgressStatus = 'pending' | 'uploading' | 'checking' | 'done' | 'error';

export interface ProgressItem {
  id: string;
  /** File name (user text). */
  name: string;
  status: ProgressStatus;
  /** Translated status text, always rendered (e.g. "Checking the file"). */
  statusLabel: string;
  /** 0 to 100, shown for `uploading`; omit for an indeterminate state. */
  progress?: number;
  /** Translated error text, shown for `error`. */
  error?: string;
}

export interface ProgressListProps {
  /** Translated accessible name of the list. */
  label: string;
  items: readonly ProgressItem[];
  /** Translated sentence announced politely when something changes (e.g. "2 of 3 files sent"). */
  announcement?: string;
  className?: string;
}

/**
 * ProgressList [T007] [FR-116] [NFR-022]: per-file status and progress. Every row shows its status
 * as text; changes are announced through a separate polite live region (not the whole list).
 */
export function ProgressList({
  label,
  items,
  announcement,
  className,
}: ProgressListProps): ReactElement {
  return (
    <div className={['ui-progress-list', className].filter(Boolean).join(' ')}>
      <ul className="ui-progress-list__items" aria-label={label}>
        {items.map((item) => {
          const showBar = item.status === 'uploading' && item.progress !== undefined;
          const value = Math.min(Math.max(item.progress ?? 0, 0), 100);
          return (
            <li key={item.id} className="ui-progress-list__item" data-status={item.status}>
              <span className="ui-progress-list__name" translate="no">
                {item.name}
              </span>
              <span className="ui-progress-list__status">{item.statusLabel}</span>
              {showBar ? (
                <progress
                  className="ui-progress-list__bar"
                  max={100}
                  value={value}
                  aria-label={item.name}
                >
                  {`${String(value)} %`}
                </progress>
              ) : null}
              {item.status === 'error' && item.error ? (
                <span className="ui-progress-list__error">{item.error}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {announcement ?? ''}
      </div>
    </div>
  );
}
