import type { ReactElement } from 'react';

type StepState = 'done' | 'current' | 'upcoming';

function stepState(index: number, current: number): StepState {
  if (index < current) return 'done';
  return index === current ? 'current' : 'upcoming';
}

export interface StepItem {
  id: string;
  /** Translated step name. */
  label: string;
}

export interface StepIndicatorProps {
  steps: readonly StepItem[];
  /** Zero-based index of the current step. */
  current: number;
  /** Translated accessible name of the list. */
  label: string;
  /** Translated state texts, always rendered so the state is never colour or shape alone. */
  doneText: string;
  currentText: string;
  upcomingText: string;
  /** Translated summary, e.g. "Step 2 of 4". */
  summary: string;
  className?: string;
}

/**
 * StepIndicator [T007] [FR-123] [NFR-022]: wizard progress. Each step has a number or a check
 * mark and a text state; the current step carries `aria-current="step"`.
 */
export function StepIndicator({
  steps,
  current,
  label,
  doneText,
  currentText,
  upcomingText,
  summary,
  className,
}: StepIndicatorProps): ReactElement {
  return (
    <div className={['ui-steps', className].filter(Boolean).join(' ')}>
      <p className="ui-steps__summary">{summary}</p>
      <ol className="ui-steps__list" aria-label={label}>
        {steps.map((step, index) => {
          const state = stepState(index, current);
          const stateText =
            state === 'done' ? doneText : state === 'current' ? currentText : upcomingText;
          return (
            <li
              key={step.id}
              className="ui-steps__item"
              data-state={state}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="ui-steps__marker" aria-hidden="true">
                {state === 'done' ? (
                  <svg viewBox="0 0 24 24" focusable="false" className="ui-steps__icon">
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                ) : (
                  String(index + 1)
                )}
              </span>
              <span className="ui-steps__label">{step.label}</span>
              <span className="ui-steps__state">{stateText}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
