import { useId, type ReactElement } from 'react';

export interface PasswordRule {
  id: string;
  /** Visible, translated rule text (e.g. "12+ characters"). */
  label: string;
  met: boolean;
}

export interface PasswordRulesProps {
  title: string;
  rules: PasswordRule[];
  /** Spoken suffixes so state is not conveyed by colour/icon alone. */
  metLabel: string;
  unmetLabel: string;
  id?: string;
}

/** Decorative glyphs (aria-hidden), not translatable text. */
const GLYPH_MET = '✓';
const GLYPH_UNMET = '○';

/** Live password checklist [T008] [FR-002] [CL-05]: icon + text + sr-only status, `aria-live=polite`. */
export function PasswordRules({
  title,
  rules,
  metLabel,
  unmetLabel,
  id,
}: PasswordRulesProps): ReactElement {
  const auto = useId();
  const titleId = `${id ?? auto}-title`;
  return (
    <div className="ui-rules" id={id}>
      <p id={titleId} className="ui-rules__title">
        {title}
      </p>
      <ul aria-labelledby={titleId} aria-live="polite" className="ui-rules__list">
        {rules.map((rule) => (
          <li
            key={rule.id}
            className={`ui-rules__item ${rule.met ? 'is-met' : 'is-unmet'}`}
            data-met={rule.met}
          >
            <span className="ui-rules__icon" aria-hidden="true">
              {rule.met ? GLYPH_MET : GLYPH_UNMET}
            </span>
            <span>{rule.label}</span>
            <span className="visually-hidden">{rule.met ? metLabel : unmetLabel}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
