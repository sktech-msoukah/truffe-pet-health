import type { ReactElement } from 'react';
import { UserText } from './UserText.tsx';

export interface ConditionBadgeProps {
  /** Translated prefix, e.g. "Active allergy". */
  prefix: string;
  /** The condition text entered by the user (rendered as plain text). */
  children: string;
  className?: string;
}

/** ConditionBadge [T008] [FR-042] [NFR-022]: "Active allergy: …" with a warning glyph and text, never colour alone. */
export function ConditionBadge({ prefix, children, className }: ConditionBadgeProps): ReactElement {
  return (
    <span className={['ui-condition', className].filter(Boolean).join(' ')}>
      <svg className="ui-condition__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3l10 18H2zM12 10v5M12 18h.01" />
      </svg>
      <span className="ui-condition__prefix">{prefix}:</span>{' '}
      <UserText as="span" className="ui-condition__text">
        {children}
      </UserText>
    </span>
  );
}
