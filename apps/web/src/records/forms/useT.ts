// Typed-loose translate function for the record forms (dynamic keys such as `valence.<code>`).
import { useTranslation } from 'react-i18next';

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export function useT(): Translate {
  const { t } = useTranslation(['records', 'reminders', 'errors', 'pets', 'calendar']);
  return t as unknown as Translate;
}
