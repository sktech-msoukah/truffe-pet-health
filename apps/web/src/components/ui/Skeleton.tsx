import type { ReactElement } from 'react';

export type SkeletonSize = 'card' | 'list' | 'line';

export interface SkeletonProps {
  /** `card`: one tall block, `list`: rows, `line`: a single text line. */
  size?: SkeletonSize;
  /** Number of repeated blocks (default 1 for card/line, 3 for list). */
  count?: number;
  /** Translated "Loading…" text, announced once through the status region. */
  label: string;
  className?: string;
}

/** Skeleton [T008] [NFR-002] [NFR-022]: placeholder with a fixed block height so nothing shifts (CLS) when data arrives. */
export function Skeleton({ size = 'card', count, label, className }: SkeletonProps): ReactElement {
  const n = Math.max(1, count ?? (size === 'list' ? 3 : 1));
  return (
    <div
      role="status"
      aria-busy="true"
      className={['ui-skeleton', `ui-skeleton--${size}`, className].filter(Boolean).join(' ')}
    >
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="ui-skeleton__block" aria-hidden="true" />
      ))}
    </div>
  );
}
