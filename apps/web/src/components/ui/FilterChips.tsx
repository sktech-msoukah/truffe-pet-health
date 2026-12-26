import type { ReactElement } from 'react';

export interface FilterChipOption<V extends string = string> {
  value: V;
  /** Translated label. */
  label: string;
}

export interface FilterChipsProps<V extends string = string> {
  /** Accessible name of the group (translated). */
  label: string;
  options: readonly FilterChipOption<V>[];
  /** Currently pressed values. */
  selected: readonly V[];
  onToggle: (value: V) => void;
  className?: string;
}

/** FilterChips [T008] [FR-073] [NFR-022]: toggle chips with `aria-pressed`; a check glyph marks pressed chips (not colour alone). */
export function FilterChips<V extends string = string>({
  label,
  options,
  selected,
  onToggle,
  className,
}: FilterChipsProps<V>): ReactElement {
  return (
    <div
      role="group"
      aria-label={label}
      className={['ui-chips', className].filter(Boolean).join(' ')}
    >
      {options.map((option) => {
        const pressed = selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            className="ui-chip"
            aria-pressed={pressed}
            onClick={() => onToggle(option.value)}
          >
            {pressed ? (
              <svg
                className="ui-chip__icon"
                viewBox="0 0 24 24"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M5 12l5 5 9-10" />
              </svg>
            ) : null}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
