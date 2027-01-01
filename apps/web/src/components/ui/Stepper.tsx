import { useRef, type KeyboardEvent, type ReactElement } from 'react';

export interface StepperStep {
  id: string;
  /** Translated step name. */
  label: string;
  /** Translated "done" / "current" / "upcoming" text, always rendered. */
  stateText: string;
}

export interface StepperProps {
  steps: readonly StepperStep[];
  /** Zero-based index of the current step. */
  current: number;
  /** Translated accessible name of the navigation. */
  label: string;
  /** Called with the step index when a reachable (already visited) step is activated. */
  onSelect?: (index: number) => void;
  className?: string;
}

type StepState = 'done' | 'current' | 'upcoming';

/** State code of a step (drives `data-state`); the visible text is `stateText`. */
function stepState(index: number, current: number): StepState {
  if (index < current) return 'done';
  return index === current ? 'current' : 'upcoming';
}

/**
 * Stepper [T009] [NFR-022]: wizard steps as buttons. Steps up to the current one are operable
 * (Enter/Space, Left/Right/Home/End move focus); later steps are disabled. The current step
 * carries `aria-current="step"`; state is always given as text.
 */
export function Stepper({
  steps,
  current,
  label,
  onSelect,
  className,
}: StepperProps): ReactElement {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = Math.min(current, steps.length - 1);
    let next = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = Math.min(index + 1, last);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = Math.max(index - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    refs.current[next]?.focus();
  };

  return (
    <nav aria-label={label} className={['ui-stepper', className].filter(Boolean).join(' ')}>
      <ol className="ui-stepper__list">
        {steps.map((step, index) => {
          const state = stepState(index, current);
          return (
            <li key={step.id} className="ui-stepper__item" data-state={state}>
              <button
                type="button"
                className="ui-stepper__button"
                ref={(el) => {
                  refs.current[index] = el;
                }}
                aria-current={state === 'current' ? 'step' : undefined}
                disabled={index > current}
                onClick={() => onSelect?.(index)}
                onKeyDown={(e) => onKeyDown(e, index)}
              >
                <span className="ui-stepper__marker" aria-hidden="true">
                  {state === 'done' ? (
                    <svg viewBox="0 0 24 24" focusable="false" className="ui-stepper__icon">
                      <path d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    String(index + 1)
                  )}
                </span>
                <span className="ui-stepper__label">{step.label}</span>
                <span className="ui-stepper__state">{step.stateText}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
