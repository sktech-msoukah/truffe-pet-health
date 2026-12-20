import { type ReactElement, type ReactNode } from 'react';
import type { AlertTone } from './Alert.tsx';

export interface BannerProps {
  tone?: AlertTone;
  children: ReactNode;
  /** Optional action (e.g. a Button "Reload"). */
  action?: ReactNode;
  /** Accessible name of the region (translated). */
  label: string;
  /** `status` (polite, default) or `alert` for urgent notices. */
  role?: 'status' | 'alert';
}

/** Banner [T008] [FR-039]: full-width persistent notice (offline, update). Live region with an accessible name. */
export function Banner({
  tone = 'info',
  children,
  action,
  label,
  role = 'status',
}: BannerProps): ReactElement {
  return (
    <div role={role} aria-label={label} className={`ui-banner ui-banner--${tone}`}>
      <div className="ui-banner__text">{children}</div>
      {action ? <div className="ui-banner__action">{action}</div> : null}
    </div>
  );
}
