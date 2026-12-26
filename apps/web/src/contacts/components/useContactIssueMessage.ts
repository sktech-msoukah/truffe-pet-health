// Text of a contact validation issue code [FR-174] (CL-14): `contacts:validation.*`, else the general messages.
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

const KEYS: Record<string, string> = {
  name_required: 'validation.nameRequired',
  invalid_phone: 'validation.invalidPhone',
  invalid_email: 'validation.invalidEmail',
  invalid_url: 'validation.invalidUrl',
  too_long: 'validation.tooLong',
  invalid_characters: 'validation.invalidCharacters',
};

export function useContactIssueMessage(): (code: string) => string {
  const { t } = useTranslation(['contacts', 'errors']);
  const text = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return useCallback(
    (code: string): string => {
      const key = KEYS[code];
      if (key) return text(`contacts:${key}`);
      return text(`errors:issue.${code}`, { defaultValue: text('errors:validation') });
    },
    [text],
  );
}
