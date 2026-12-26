import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';

export interface DialogProps {
  open: boolean;
  /** Called on Escape, backdrop click (unless `busy`) and when the browser closes the modal itself. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** While busy, Escape and the backdrop do not close the dialog. */
  busy?: boolean;
  /** Element to focus on open (default: the first focusable element, natively). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Body content (fields, alerts). */
  children?: ReactNode;
  /** Action buttons, rendered after the body. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Dialog [T009] [FR-031] [FR-192] [NFR-022]: native modal `<dialog>` opened with `showModal()`
 * (inert page behind, focus containment), labelled by its title and description. Escape closes
 * unless `busy`; `onClose` also fires when the browser closes the modal so the parent state stays
 * in sync; focus returns to the element that had it before opening.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  busy = false,
  initialFocusRef,
  children,
  actions,
  className,
}: DialogProps): ReactElement {
  const auto = useId();
  const titleId = `${auto}-title`;
  const descriptionId = description ? `${auto}-description` : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      element.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
    if (!open && opener.current) {
      const target = opener.current;
      opener.current = null;
      if (target.isConnected) target.focus();
    }
  }, [open, initialFocusRef]);

  function onCancel(event: SyntheticEvent): void {
    if (event.target !== event.currentTarget) return; // a nested dialog's Escape (bubbled by React)
    event.preventDefault();
    if (!busy) onClose();
  }

  // React bubbles the native `close` of a nested <dialog> up the React tree: only react to our own.
  function onNativeClose(event: SyntheticEvent): void {
    if (event.target === event.currentTarget) onClose();
  }

  function onBackdropClick(event: MouseEvent<HTMLDialogElement>): void {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  return (
    // The native element handles Escape (cancel event); the backdrop is a click on the element itself.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy || undefined}
      className={['ui-dialog', className].filter(Boolean).join(' ')}
      onCancel={onCancel}
      onClose={onNativeClose}
      onClick={onBackdropClick}
    >
      {open ? (
        <>
          <h3 id={titleId}>{title}</h3>
          {description ? <p id={descriptionId}>{description}</p> : null}
          {children}
          {actions ? <div className="ui-dialog__actions">{actions}</div> : null}
        </>
      ) : null}
    </dialog>
  );
}
