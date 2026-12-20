import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';
const ICONS: Record<AlertTone, string> = { info: 'i', success: '✓', warning: '!', danger: '×' };

export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
}

/** Alert [T008]: inline message; `danger` uses role=alert, others role=status. Icon + text, never colour alone. */
export const Alert = forwardRef<HTMLDivElement, AlertProps>(function Alert(
  { tone = 'info', title, children, className, role, ...rest },
  ref,
) {
  return (
    <div
      {...rest}
      ref={ref}
      role={role ?? (tone === 'danger' ? 'alert' : 'status')}
      className={['ui-alert', `ui-alert--${tone}`, className].filter(Boolean).join(' ')}
    >
      <span className="ui-alert__icon" aria-hidden="true">
        {ICONS[tone]}
      </span>
      <div className="ui-alert__body">
        {title ? <p className="ui-alert__title">{title}</p> : null}
        {children ? <div>{children}</div> : null}
      </div>
    </div>
  );
});
