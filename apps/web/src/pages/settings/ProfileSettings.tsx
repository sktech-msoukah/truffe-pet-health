// Profile settings [US-008] [FR-016] [FR-019] [FR-036] [NFR-022]: display name, language, time zone,
// home country. Saved with `If-Match`; offline-safe; the display name preview is user text.
import { COUNTRY_CODES } from '@truffe-pet-health/shared/reference/countries';
import { PreferencesUpdateSchema, type Preferences } from '@truffe-pet-health/shared/api/account';
import { SUPPORTED_LANGS } from '@truffe-pet-health/shared/i18n';
import { useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreferences } from '../../api/account.ts';
import {
  Alert,
  Button,
  FormErrorSummary,
  Select,
  TextField,
  UserText,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { SaveFeedback } from './SaveFeedback.tsx';
import { toUpdate, usePreferencesSave } from './usePreferencesSave.ts';

type Field = 'displayName' | 'homeCountry' | 'timeZone';
const IDS: Record<Field, string> = {
  displayName: 'profile-name',
  homeCountry: 'profile-country',
  timeZone: 'profile-zone',
};

function allTimeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const set = new Set(zones);
  set.add('UTC');
  set.add(current);
  return [...set].sort();
}

function ProfileForm({
  prefs,
  onReload,
}: {
  prefs: Preferences;
  onReload: () => void;
}): ReactElement {
  const { t, i18n } = useTranslation(['account', 'errors', 'common']);
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const { save, pending, conflict, serverError, saved, reset } = usePreferencesSave(prefs);
  const [name, setName] = useState(prefs.displayName ?? '');
  const [language, setLanguage] = useState<string>(prefs.language);
  const [timeZone, setTimeZone] = useState(prefs.timeZone);
  const [country, setCountry] = useState<string>(prefs.homeCountry);
  const [zoneQuery, setZoneQuery] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [focusSignal, setFocusSignal] = useState(0);
  // The device zone is deliberately not the account zone (FR-016 "device default").
  // eslint-disable-next-line no-restricted-syntax
  const device = useMemo(() => new Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  const zones = useMemo(() => allTimeZones(prefs.timeZone), [prefs.timeZone]);
  const visibleZones = useMemo(() => {
    const q = zoneQuery.trim().toLowerCase();
    const list = q ? zones.filter((z) => z.toLowerCase().replace(/_/g, ' ').includes(q)) : zones;
    return list.includes(timeZone) ? list : [timeZone, ...list];
  }, [zones, zoneQuery, timeZone]);
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames([lang], { type: 'region' });
    return COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
      a.name.localeCompare(b.name, lang),
    );
  }, [lang]);

  const submit = useOfflineAwareSubmit(async () => {
    reset();
    const parsed = PreferencesUpdateSchema.safeParse({
      ...toUpdate(prefs),
      displayName: name.trim() === '' ? null : name,
      language,
      timeZone,
      homeCountry: country,
    });
    if (!parsed.success) {
      const found: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field !== 'displayName' && field !== 'homeCountry' && field !== 'timeZone') continue;
        found[field] ??=
          issue.code === 'too_big'
            ? t('errors:field.tooLong', { max: 80 })
            : t('errors:field.required');
      }
      setErrors(found);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    await save(parsed.data);
  });

  const summary: FormErrorItem[] = (Object.keys(IDS) as Field[])
    .filter((f) => errors[f])
    .map((f) => ({ fieldId: IDS[f], message: errors[f] }));
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void submit.submit();
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <FormErrorSummary title={t('errors:validation')} errors={summary} focusSignal={focusSignal} />
      <TextField
        id={IDS.displayName}
        label={t('account:profile.displayName')}
        hint={t('account:profile.displayNameHint')}
        autoComplete="nickname"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.displayName}
      />
      {name.trim() ? (
        <p className="settings-preview">
          {t('account:profile.previewLabel')} <UserText>{name.trim()}</UserText>
        </p>
      ) : null}
      <Select
        label={t('account:profile.language')}
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
      >
        {SUPPORTED_LANGS.map((code) => (
          <option key={code} value={code} lang={code}>
            {code === 'fr' ? t('account:profile.languageFr') : t('account:profile.languageEn')}
          </option>
        ))}
      </Select>
      <TextField
        label={t('account:profile.timeZoneSearch')}
        type="search"
        autoComplete="off"
        value={zoneQuery}
        onChange={(e) => setZoneQuery(e.target.value)}
      />
      <Select
        id={IDS.timeZone}
        label={t('account:profile.timeZone')}
        value={timeZone}
        onChange={(e) => setTimeZone(e.target.value)}
        error={errors.timeZone}
      >
        {visibleZones.map((zone) => (
          <option key={zone} value={zone}>
            {zone}
          </option>
        ))}
      </Select>
      {device && device !== timeZone ? (
        <Button variant="ghost" onClick={() => setTimeZone(device)}>
          {t('account:profile.timeZoneDeviceDefault', { zone: device })}
        </Button>
      ) : null}
      <Select
        id={IDS.homeCountry}
        label={t('account:profile.homeCountry')}
        value={country}
        onChange={(e) => setCountry(e.target.value)}
        error={errors.homeCountry}
      >
        {countries.map(({ code, name: label }) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </Select>
      <SaveFeedback
        offlineMessage={submit.offlineMessage}
        conflict={conflict}
        serverError={serverError}
        savedMessage={saved ? t('account:profile.saved') : null}
        onReload={onReload}
      />
      <Button type="submit" loading={pending} disabled={submit.disabled}>
        {t('account:profile.save')}
      </Button>
    </form>
  );
}

export function ProfileSettings(): ReactElement {
  const { t } = useTranslation(['account', 'common']);
  const query = usePreferences();
  const [generation, setGeneration] = useState(0);
  return (
    <section className="settings-page" aria-labelledby="profile-title">
      <h1 id="profile-title">{t('account:profile.title')}</h1>
      {query.isPending ? (
        <p role="status">{t('common:status.loading')}</p>
      ) : query.isError ? (
        <>
          <Alert tone="danger">{t('account:profile.loadError')}</Alert>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('common:configError.retry')}
          </Button>
        </>
      ) : (
        <ProfileForm
          key={generation}
          prefs={query.data}
          onReload={() => {
            void query.refetch().then(() => setGeneration((n) => n + 1));
          }}
        />
      )}
    </section>
  );
}
