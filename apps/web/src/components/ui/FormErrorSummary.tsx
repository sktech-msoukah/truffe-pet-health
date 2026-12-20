import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from 'react';

export interface FormErrorItem {
  /** Id of the invalid control the entry links to. */
  fieldId: string;
  message: ReactNode;
}

export interface FormErrorSummaryProps {
  title: ReactNode;
  errors: FormErrorItem[];
  /** Increment after each failed submit to move focus to the summary again. */
  focusSignal?: number;
}

/** Error summary [T008] [FR-002] [NFR-022]: focused on submit errors, each entry links to its field. */
export const FormErrorSummary = forwardRef<HTMLDivElement, FormErrorSummaryProps>(
  function FormErrorSummary({ title, errors, focusSignal = 0 }, ref) {
    const local = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => local.current!);
    const has = errors.length > 0;
    useEffect(() => {
      if (has && focusSignal > 0) local.current?.focus();
    }, [focusSignal, has]);
    if (!has) return null;
    return (
      <div
        ref={local}
        tabIndex={-1}
        role="alert"
        className="ui-summary"
        aria-labelledby="ui-summary-title"
      >
        <p id="ui-summary-title" className="ui-summary__title">
          {title}
        </p>
        <ul className="ui-summary__list">
          {errors.map((e) => (
            <li key={e.fieldId}>
              <a
                href={`#${e.fieldId}`}
                onClick={(ev) => {
                  const target = document.getElementById(e.fieldId);
                  if (target) {
                    ev.preventDefault();
                    target.focus();
                  }
                }}
              >
                {e.message}
              </a>
            </li>
          ))}
        </ul>
      </div>
    );
  },
);
