// DashboardSection [US-018] [FR-046] [FR-047] (CL-17): a titled block of the dashboard. A reserved slot (`trips` of 010,
// `imports` of 007) renders nothing while its data is absent or empty: no heading, no space, no layout shift.
import { type ReactElement, type ReactNode, type Ref } from 'react';

export interface DashboardSectionProps {
  /** Stable id, also the prefix of the heading id. */
  id: string;
  title: string;
  /** Data of the section; with `hideWhenEmpty`, `undefined` or `[]` renders nothing. */
  items?: readonly unknown[] | undefined;
  hideWhenEmpty?: boolean;
  /** Focus target after a quick action removed the focused item. */
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode | ((items: readonly unknown[]) => ReactNode);
}

export function DashboardSection({
  id,
  title,
  items,
  hideWhenEmpty = false,
  headingRef,
  children,
}: DashboardSectionProps): ReactElement | null {
  if (hideWhenEmpty && (items === undefined || items.length === 0)) return null;
  const headingId = `dashboard-${id}-title`;
  return (
    <section className="dashboard-section" data-section={id} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="dashboard-section__title">
        {title}
      </h2>
      {typeof children === 'function' ? children(items ?? []) : children}
    </section>
  );
}
