// Text of a validation issue code of the reminder forms [US-032] [FR-087] [FR-090]: `errors:issue.<code>`, with
// the general validation message when a code has no dedicated text.
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

export function useIssueMessage(): (code: string) => string {
  const { t } = useTranslation(['errors', 'reminders']);
  const text = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return useCallback(
    (code: string): string => {
      if (code === 'invalid_time') return text('reminders:form.dueTimeHint');
      return text(`errors:issue.${code}`, { defaultValue: text('errors:validation') });
    },
    [text],
  );
}
