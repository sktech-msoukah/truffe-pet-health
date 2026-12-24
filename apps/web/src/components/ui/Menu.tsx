import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Destructive action: also shown with a text cue by the label itself, colour is secondary. */
  danger?: boolean;
}

export interface MenuProps {
  /** Accessible name of the trigger (and its visible text unless `children` is given). */
  label: string;
  items: readonly MenuItem[];
  /** Custom trigger content (e.g. an icon); `label` still names the button. */
  children?: ReactNode;
  className?: string;
}

/**
 * Menu [T008] [FR-086] [NFR-022]: menu button (WAI-ARIA menu button pattern). Enter, Space or
 * ArrowDown open it on the first item, ArrowUp on the last; arrows, Home and End move,
 * Escape closes and returns focus to the button, Tab closes, outside click closes.
 */
export function Menu({ label, items, children, className }: MenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocus = useRef<'first' | 'last' | null>(null);
  const listId = useId();

  const enabled = items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0);

  useEffect(() => {
    if (!open || pendingFocus.current === null) return;
    const target = pendingFocus.current === 'first' ? enabled[0] : enabled[enabled.length - 1];
    pendingFocus.current = null;
    if (target !== undefined) itemRefs.current[target]?.focus();
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const close = (restoreFocus: boolean): void => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      pendingFocus.current = 'first';
      setOpen(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      pendingFocus.current = 'last';
      setOpen(true);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const current = itemRefs.current.findIndex((el) => el === document.activeElement);
    const pos = enabled.indexOf(current);
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowDown':
        next = enabled[(pos + 1) % enabled.length];
        break;
      case 'ArrowUp':
        next = enabled[(pos - 1 + enabled.length) % enabled.length];
        break;
      case 'Home':
        next = enabled[0];
        break;
      case 'End':
        next = enabled[enabled.length - 1];
        break;
      case 'Escape':
        event.preventDefault();
        close(true);
        return;
      case 'Tab':
        close(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    if (next !== undefined) itemRefs.current[next]?.focus();
  };

  return (
    <div ref={rootRef} className={['ui-menu', className].filter(Boolean).join(' ')}>
      <button
        ref={buttonRef}
        type="button"
        className="ui-menu__button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={children ? label : undefined}
        onClick={() => {
          pendingFocus.current = 'first';
          setOpen((v) => !v);
        }}
        onKeyDown={onButtonKeyDown}
      >
        {children ?? label}
      </button>
      <ul
        id={listId}
        role="menu"
        aria-label={label}
        className="ui-menu__list"
        hidden={!open}
        onKeyDown={onListKeyDown}
      >
        {items.map((item, i) => (
          <li key={item.id} role="none">
            <button
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled ? 'true' : undefined}
              className={['ui-menu__item', item.danger ? 'ui-menu__item--danger' : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                if (item.disabled) return;
                close(true);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
