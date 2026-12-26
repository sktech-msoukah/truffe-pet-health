import type { ReactElement } from 'react';

export type FieldFlagKind = 'not_found' | 'not_readable' | 'check';

export interface FieldFlagProps {
  kind: FieldFlagKind;
  /** Translated text: "Not found", "Not readable" or "Check this value". */
  label: string;
  className?: string;
}

const PATHS: Record<FieldFlagKind, string> = {
  not_found: 'M6 6l12 12M18 6L6 18',
  not_readable: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM4 20L20 4',
  check: 'M12 4l9 16H3zM12 10v4M12 17h.01',
};

/**
 * FieldFlag [T007] [FR-138] [NFR-022]: small flag on a proposed field that needs the user's
 * attention. Icon + text, never colour alone.
 */
export function FieldFlag({ kind, label, className }: FieldFlagProps): ReactElement {
  return (
    <span className={['ui-field-flag', className].filter(Boolean).join(' ')} data-kind={kind}>
      <svg className="ui-field-flag__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[kind]} />
      </svg>
      <span className="ui-field-flag__text">{label}</span>
    </span>
  );
}
