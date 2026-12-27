import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

export type SplitViewPane = 'document' | 'proposals';

export interface SplitViewProps {
  /** Content of the source document pane. */
  document: ReactNode;
  /** Content of the proposals pane. */
  proposals: ReactNode;
  /** Translated tab labels ("Document", "Proposals"). */
  documentLabel: string;
  proposalsLabel: string;
  /** Translated accessible name of the tab list. */
  tabListLabel: string;
  /** Controlled pane for the stacked layout (< 1,024 px). */
  pane?: SplitViewPane;
  onPaneChange?: (pane: SplitViewPane) => void;
  className?: string;
}

const ORDER: readonly SplitViewPane[] = ['document', 'proposals'];

/**
 * SplitView [T007] [FR-136] [NFR-022]: two panes side by side from 1,024 px (grid with
 * `minmax(0, 1fr)`), stacked below with a tab list that shows one pane at a time. Both panes stay
 * in the DOM; layout and visibility are CSS only (`data-pane`, no inline style).
 */
export function SplitView({
  document: documentPane,
  proposals,
  documentLabel,
  proposalsLabel,
  tabListLabel,
  pane,
  onPaneChange,
  className,
}: SplitViewProps): ReactElement {
  const base = useId();
  const [inner, setInner] = useState<SplitViewPane>('document');
  const active = pane ?? inner;
  const tabs = useRef<Partial<Record<SplitViewPane, HTMLButtonElement | null>>>({});
  const select = (next: SplitViewPane, focus = false): void => {
    setInner(next);
    onPaneChange?.(next);
    if (focus) tabs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const index = ORDER.indexOf(active);
    let next: SplitViewPane | undefined;
    if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key))
      next = ORDER[(index + 1) % ORDER.length];
    else if (event.key === 'Home') next = 'document';
    else if (event.key === 'End') next = 'proposals';
    if (next) {
      event.preventDefault();
      select(next, true);
    }
  };
  const labels: Record<SplitViewPane, string> = {
    document: documentLabel,
    proposals: proposalsLabel,
  };
  return (
    <div className={['ui-split', className].filter(Boolean).join(' ')} data-pane={active}>
      <div role="tablist" aria-label={tabListLabel} className="ui-split__tabs">
        {ORDER.map((id) => (
          <button
            key={id}
            ref={(node) => {
              tabs.current[id] = node;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${id}`}
            aria-selected={active === id}
            aria-controls={`${base}-panel-${id}`}
            tabIndex={active === id ? 0 : -1}
            className="ui-split__tab"
            onKeyDown={onKeyDown}
            onClick={() => {
              select(id);
            }}
          >
            {labels[id]}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel-document`}
        aria-labelledby={`${base}-tab-document`}
        className="ui-split__pane ui-split__pane--document"
      >
        {documentPane}
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel-proposals`}
        aria-labelledby={`${base}-tab-proposals`}
        className="ui-split__pane ui-split__pane--proposals"
      >
        {proposals}
      </div>
    </div>
  );
}
