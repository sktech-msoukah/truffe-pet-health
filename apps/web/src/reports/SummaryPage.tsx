// Health summary form of 011 [US-059] [FR-177] [FR-178] [NFR-022] (CL-09): seven sections, visits period, PDF language
// (default = account language), optional owner name and phone (used for this PDF only, never stored), "Generate".
import {
  SUMMARY_SECTIONS,
  SummaryOwnerSchema,
  SummaryRequestSchema,
  type SummaryLanguage,
  type SummaryRequest,
  type SummarySection,
} from '@truffe-pet-health/shared/api/reports';
import { SUMMARY_LIMITS } from '@truffe-pet-health/shared/reports/limits';
import { type TFunction } from 'i18next';
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { petErrorState, usePet } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Banner,
  Button,
  Checkbox,
  FormErrorSummary,
  SegmentedControl,
  Skeleton,
  TextField,
  UserText,
  type FormErrorItem,
} from '../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { summaryFailure, summaryFileName, useGenerateSummary, type SummaryFailure } from './api.ts';
import { SectionPicker, type PeriodOption } from './SectionPicker.tsx';
import { SummaryResult } from './SummaryResult.tsx';
import '../styles/reports.css';

interface Generated {
  blob: Blob;
  fileName: string;
}

function failureText(failure: SummaryFailure, t: TFunction<'reports'>): string {
  switch (failure.kind) {
    case 'rate_limited':
      return failure.minutes === undefined
        ? t('result.rateLimitedNoTime')
        : t('result.rateLimited', { minutes: failure.minutes });
    case 'too_large':
      return t('result.tooLarge');
    case 'unavailable':
      return t('result.unavailable');
    case 'not_found':
      return t('result.notFound');
    default:
      return t('result.failed');
  }
}

function SummaryForm({ petId, petName }: { petId: string; petName: string }): ReactElement {
  const { t } = useTranslation('reports');
  const format = useUserFormat();
  const accountLang: SummaryLanguage = format.lang.startsWith('en') ? 'en' : 'fr';
  const [sections, setSections] = useState<SummarySection[]>([...SUMMARY_SECTIONS]);
  const [period, setPeriod] = useState<PeriodOption>('12');
  const [language, setLanguage] = useState<SummaryLanguage>(accountLang);
  const [includeOwner, setIncludeOwner] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [result, setResult] = useState<Generated | null>(null);
  const [failure, setFailure] = useState<SummaryFailure | null>(null);
  const firstControl = useRef<HTMLDivElement>(null);
  const generate = useGenerateSummary(petId);
  const busy = useRef(false);

  const noSection = sections.length === 0;

  async function run(): Promise<void> {
    if (busy.current || noSection) return;
    const nextErrors: { name?: string; phone?: string } = {};
    if (includeOwner) {
      const parsed = SummaryOwnerSchema.safeParse({ name: ownerName, phone: ownerPhone });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          if (issue.path[0] === 'name') nextErrors.name = t('form.ownerNameRequired');
          if (issue.path[0] === 'phone') nextErrors.phone = t('form.ownerPhoneRequired');
        }
      }
    }
    setErrors(nextErrors);
    if (nextErrors.name || nextErrors.phone) {
      setFocusSignal((n) => n + 1);
      return;
    }
    const body: SummaryRequest = SummaryRequestSchema.parse({
      language,
      sections,
      ...(sections.includes('visits')
        ? { visitsPeriodMonths: period === 'all' ? 'all' : Number(period) }
        : {}),
      ...(includeOwner ? { owner: { name: ownerName, phone: ownerPhone } } : {}),
    });
    busy.current = true;
    setFailure(null);
    setResult(null);
    try {
      const blob = await generate.mutateAsync(body);
      setResult({ blob, fileName: summaryFileName(petName) });
    } catch (error) {
      setFailure(summaryFailure(error));
    } finally {
      busy.current = false;
    }
  }

  const offline = useOfflineAwareSubmit(run);

  const summaryErrors: FormErrorItem[] = [
    ...(errors.name ? [{ fieldId: 'reports-owner-name', message: errors.name }] : []),
    ...(errors.phone ? [{ fieldId: 'reports-owner-phone', message: errors.phone }] : []),
  ];

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    void offline.submit();
  }

  function changeOptions(): void {
    setResult(null);
    firstControl.current?.querySelector<HTMLElement>('input, select, button')?.focus();
  }

  return (
    <>
      <p>{t('form.intro', { petName })}</p>
      <form onSubmit={onSubmit} noValidate className="reports-form" aria-busy={generate.isPending}>
        <FormErrorSummary
          title={t('form.errorSummary')}
          errors={summaryErrors}
          focusSignal={focusSignal}
        />
        <div ref={firstControl}>
          <SectionPicker
            selected={sections}
            onChange={setSections}
            period={period}
            onPeriodChange={setPeriod}
            error={noSection ? t('form.sectionsRequired') : undefined}
          />
        </div>
        <SegmentedControl<SummaryLanguage>
          legend={t('form.languageLegend')}
          value={language}
          onChange={setLanguage}
          options={[
            { value: 'fr', label: <span lang="fr">{t('form.languageFr', { lng: 'fr' })}</span> },
            { value: 'en', label: <span lang="en">{t('form.languageEn', { lng: 'en' })}</span> },
          ]}
        />
        <p className="ui-field__hint">{t('form.languageHint')}</p>
        <fieldset className="reports-fieldset">
          <legend className="ui-field__label">{t('form.ownerLegend')}</legend>
          <Checkbox
            label={t('form.ownerCheckbox')}
            checked={includeOwner}
            onChange={(event) => {
              setIncludeOwner(event.target.checked);
              if (!event.target.checked) setErrors({});
            }}
          />
          {includeOwner ? (
            <>
              <TextField
                id="reports-owner-name"
                label={t('form.ownerName')}
                value={ownerName}
                maxLength={SUMMARY_LIMITS.ownerNameMax}
                autoComplete="name"
                error={errors.name}
                onChange={(event) => {
                  setOwnerName(event.target.value);
                }}
              />
              <TextField
                id="reports-owner-phone"
                label={t('form.ownerPhone')}
                type="tel"
                inputMode="tel"
                value={ownerPhone}
                maxLength={SUMMARY_LIMITS.ownerPhoneMax}
                autoComplete="tel"
                error={errors.phone}
                onChange={(event) => {
                  setOwnerPhone(event.target.value);
                }}
              />
              <Banner tone="info" label={t('form.ownerLegend')}>
                {t('form.ownerHint')}
              </Banner>
            </>
          ) : null}
        </fieldset>
        {offline.offline ? <Alert tone="warning">{t('form.offline')}</Alert> : null}
        <div className="reports-form__actions">
          <Button
            type="submit"
            disabled={noSection || offline.disabled}
            loading={generate.isPending}
            loadingLabel={t('form.generating')}
          >
            {generate.isPending ? t('form.generating') : t('form.submit')}
          </Button>
        </div>
      </form>
      <div className="reports-live" aria-live="polite">
        {failure ? (
          <Alert tone="danger">
            <p>{failureText(failure, t)}</p>
            {failure.kind === 'not_found' ? (
              <Link to="/app/pets">{t('result.backToList')}</Link>
            ) : failure.kind === 'unavailable' || failure.kind === 'failed' ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void offline.submit();
                }}
              >
                {t('result.retry')}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {result ? (
          <SummaryResult
            blob={result.blob}
            fileName={result.fileName}
            onChangeOptions={changeOptions}
          />
        ) : null}
      </div>
    </>
  );
}

export function SummaryPage(): ReactElement {
  const { t } = useTranslation('reports');
  const { petId = '' } = useParams();
  const pet = usePet(petId);

  let body: ReactElement;
  if (pet.isPending) {
    body = (
      <div aria-busy="true">
        <Skeleton label={t('form.loading')} />
      </div>
    );
  } else if (pet.isError) {
    const notFound = petErrorState(pet.error).kind === 'not_found';
    body = (
      <Alert tone="danger">
        <p>{notFound ? t('result.notFound') : t('form.loadError')}</p>
        {notFound ? (
          <Link to="/app/pets">{t('result.backToList')}</Link>
        ) : (
          <Button
            variant="secondary"
            onClick={() => {
              void pet.refetch();
            }}
          >
            {t('result.retry')}
          </Button>
        )}
      </Alert>
    );
  } else {
    body = <SummaryForm petId={petId} petName={pet.data.pet.name} />;
  }

  return (
    <div className="reports-page">
      <PageHeading>{t('form.title')}</PageHeading>
      {pet.data ? (
        <p className="reports-page__pet">
          <UserText>{pet.data.pet.name}</UserText>
        </p>
      ) : null}
      {body}
      <p className="pets-page__switch">
        <Link to={`/app/pets/${encodeURIComponent(petId)}`}>{t('form.back')}</Link>
      </p>
    </div>
  );
}
