// Shared save logic of the Profile and Notifications screens [US-008] [FR-016] [FR-017]:
// `PUT /v1/me/preferences` with `If-Match`; a stale version shows a conflict message with reload.
import { type Preferences, type PreferencesUpdate } from '@truffe-pet-health/shared/api/account';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUpdatePreferences } from '../../api/account.ts';
import { ApiClientError } from '../../api/client.ts';
import { errorText } from './messages.ts';

export interface PreferencesSave {
  save: (update: PreferencesUpdate) => Promise<boolean>;
  pending: boolean;
  conflict: boolean;
  serverError: string | null;
  saved: boolean;
  reset: () => void;
}

export function usePreferencesSave(prefs: Preferences): PreferencesSave {
  const { t } = useTranslation(['errors']);
  const mutation = useUpdatePreferences();
  const [conflict, setConflict] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { mutateAsync } = mutation;

  const save = useCallback(
    async (update: PreferencesUpdate): Promise<boolean> => {
      setConflict(false);
      setServerError(null);
      setSaved(false);
      try {
        await mutateAsync({ version: prefs.version, update });
        setSaved(true);
        return true;
      } catch (error) {
        if (
          error instanceof ApiClientError &&
          (error.code === 'VERSION_CONFLICT' || error.status === 412 || error.status === 409)
        ) {
          setConflict(true);
        } else {
          setServerError(errorText(t, error));
        }
        return false;
      }
    },
    [mutateAsync, prefs.version, t],
  );

  const reset = useCallback((): void => {
    setConflict(false);
    setServerError(null);
    setSaved(false);
  }, []);

  return { save, pending: mutation.isPending, conflict, serverError, saved, reset };
}

/** The writable part of a stored preferences document. */
export function toUpdate(prefs: Preferences): PreferencesUpdate {
  return {
    displayName: prefs.displayName ?? null,
    language: prefs.language,
    timeZone: prefs.timeZone,
    homeCountry: prefs.homeCountry,
    notify: prefs.notify,
  };
}
