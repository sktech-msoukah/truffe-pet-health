import type { ReactElement, ReactNode } from 'react';

export interface DescriptionItem {
  key: string;
  term: ReactNode;
  description: ReactNode;
}

export interface DescriptionListProps {
  items: readonly DescriptionItem[];
  className?: string;
}

/** DescriptionList [T009] [US-065] [NFR-022]: `<dl>` of term/description groups, stacked at 320 px. */
export function DescriptionList({ items, className }: DescriptionListProps): ReactElement {
  return (
    <dl className={['ui-dl', className].filter(Boolean).join(' ')}>
      {items.map((item) => (
        <div key={item.key} className="ui-dl__group">
          <dt>{item.term}</dt>
          <dd>{item.description}</dd>
        </div>
      ))}
    </dl>
  );
}
