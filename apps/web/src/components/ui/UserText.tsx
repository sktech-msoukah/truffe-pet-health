import { type ElementType, type ReactElement } from 'react';

export interface UserTextProps {
  /** Free text typed by a user (pet name, notes...). Rendered as is, never passed to `t()`. */
  children: string;
  /** Element to render (default `span`). */
  as?: ElementType;
  className?: string;
}

/**
 * UserText [T018] [FR-036] (CL-13): renders user-entered free text. `translate="no"` keeps
 * browsers from machine-translating it; the text is never looked up in i18n.
 */
export function UserText({ children, as: Tag = 'span', className }: UserTextProps): ReactElement {
  return (
    <Tag translate="no" className={className}>
      {children}
    </Tag>
  );
}
