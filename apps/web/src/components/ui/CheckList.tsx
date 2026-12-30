import type { ReactElement, ReactNode } from 'react';

export const CHECK_STATUSES = ['pass', 'fail', 'verify', 'nocount', 'na'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export interface CheckListItem {
  id: string;
  status: CheckStatus;
  /** Translated status label: always rendered, so a status is never conveyed by colour or glyph alone. */
  statusLabel: string;
  /** Item text (already translated by the caller). */
  text: ReactNode;
  /** Optional nested details (explanation, dates, sub-list). */
  details?: ReactNode;
}

export interface CheckListProps {
  /** Accessible name of the list (translated by the caller). */
  label: string;
  items: readonly CheckListItem[];
  className?: string;
}

/** 24x24 stroke paths, one distinct silhouette per status. */
const PATHS: Record<CheckStatus, string> = {
  // check in circle
  pass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  // cross in circle
  fail: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  // question mark in circle
  verify:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01',
  // slash in circle
  nocount: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12',
  // dash in circle
  na: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h8',
};

/** CheckList [T011] [FR-154] [NFR-022]: list of checks, each with a glyph and a visible status label. */
export function CheckList({ label, items, className }: CheckListProps): ReactElement {
  return (
    <ul aria-label={label} className={['ui-checks', className].filter(Boolean).join(' ')}>
      {items.map((item) => (
        <li key={item.id} className="ui-checks__item" data-status={item.status}>
          <svg className="ui-checks__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={PATHS[item.status]} />
          </svg>
          <div className="ui-checks__body">
            <p className="ui-checks__line">
              <span className="ui-checks__status">{item.statusLabel}</span>
              <span className="ui-checks__text">{item.text}</span>
            </p>
            {item.details ? <div className="ui-checks__details">{item.details}</div> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
