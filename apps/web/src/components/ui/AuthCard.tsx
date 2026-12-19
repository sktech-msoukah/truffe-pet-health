import { useId, type ReactElement, type ReactNode } from 'react';

export interface AuthCardProps {
  title: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
  /** Secondary links under the card (e.g. "Forgot password?"). */
  footer?: ReactNode;
  /** Brand mark slot; defaults to a paw decoration. */
  brand?: ReactNode;
}

/** AuthCard layout [T008] [FR-037]: centred, warm card for auth pages; fits 320 px. The heading is an h1. */
export function AuthCard({ title, intro, children, footer, brand }: AuthCardProps): ReactElement {
  const titleId = useId();
  return (
    <section className="auth-card" aria-labelledby={titleId}>
      <div className="auth-card__mark" aria-hidden="true">
        {brand ?? (
          <svg viewBox="0 0 48 48" width="40" height="40" focusable="false">
            <g fill="currentColor">
              <ellipse cx="24" cy="31" rx="10" ry="8" />
              <ellipse cx="11" cy="21" rx="4" ry="5.5" />
              <ellipse cx="20" cy="12" rx="4" ry="5.5" />
              <ellipse cx="29" cy="12" rx="4" ry="5.5" />
              <ellipse cx="37" cy="21" rx="4" ry="5.5" />
            </g>
          </svg>
        )}
      </div>
      <h1 id={titleId} className="auth-card__title">
        {title}
      </h1>
      {intro ? <p className="auth-card__intro">{intro}</p> : null}
      <div className="auth-card__body">{children}</div>
      {footer ? <div className="auth-card__footer">{footer}</div> : null}
    </section>
  );
}
