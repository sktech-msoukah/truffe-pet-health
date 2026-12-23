import { useId, type ReactElement, type ReactNode } from 'react';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  /** Group label (rendered as the fieldset legend). */
  legend: ReactNode;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * SegmentedControl [T007] [FR-060] [NFR-022]: native radio group (arrows, Tab, form semantics),
 * 44 px targets, visible focus ring, selected state shown by a check mark and not by colour alone.
 */
export function SegmentedControl<T extends string = string>({
  legend,
  options,
  value,
  onChange,
  name,
  disabled = false,
  className,
}: SegmentedControlProps<T>): ReactElement {
  const auto = useId();
  const group = name ?? `seg-${auto}`;
  return (
    <fieldset
      className={['ui-segmented', className].filter(Boolean).join(' ')}
      disabled={disabled || undefined}
    >
      <legend className="ui-field__label">{legend}</legend>
      <div className="ui-segmented__options">
        {options.map((option) => (
          <label key={option.value} className="ui-segmented__option">
            <input
              type="radio"
              className="ui-segmented__input"
              name={group}
              value={option.value}
              checked={option.value === value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
            />
            <span className="ui-segmented__text">{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
