import type { ReactElement } from 'react';

export interface EmergencyBadgeProps {
  /** Translated text (e.g. "Emergency"): always rendered, so the badge never relies on colour. */
  label: string;
  className?: string;
}

/** EmergencyBadge [T007] [FR-174] [NFR-022]: cross glyph + visible text label. */
export function EmergencyBadge({ label, className }: EmergencyBadgeProps): ReactElement {
  return (
    <span className={['ui-emergency', className].filter(Boolean).join(' ')}>
      <svg className="ui-emergency__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" />
      </svg>
      <span>{label}</span>
    </span>
  );
}
