// Trip wizard of 010 [US-052] [FR-158] [FR-159] [FR-165] [FR-167] [NFR-022] (CL-01, CL-06, CL-31): pets, route,
// dates (entry time in the destination zone), review. `mode="check"` is the quick check (nothing saved, CL-31);
// `mode="plan"` can also save. State lives in memory only (no browser storage). Validation uses the shared schemas;
// the server codes (`entry_time_required`, `nonexistent_local_time`, ...) are mapped onto the fields.
import {
  TravelCheckInputSchema,
  TravelPlanInputSchema,
  refineTravelDatesAgainstToday,
  type TravelCheckInput,
  type TravelCheckResult,
  type TravelCoverage,
} from '@truffe-pet-health/shared/api/travel';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { COUNTRY_CODES } from '@truffe-pet-health/shared/reference/countries';
import { useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { zoneName } from './DeadlineText.tsx';
import { Link, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { usePreferences } from '../api/account.ts';
import { ApiClientError } from '../api/client.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  Checkbox,
  FormErrorSummary,
  Select,
  Skeleton,
  Stepper,
  TextField,
  TimeField,
  ZoneLabel,
  type FormErrorItem,
} from '../components/ui/index.ts';
import {
  travelConflictReason,
  travelPlanConflict,
  useCreateTravelPlan,
  useUpdateTravelPlan,
  useIdempotencyKey,
  useRunTravelCheck,
  useTravelCoverage,
  type TravelPlanView,
} from './api.ts';
import { NotCovered } from './NotCovered.tsx';
import { TripChecklist } from './TripChecklist.tsx';
import '../styles/travel.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Field =
  'petIds' | 'origin' | 'destination' | 'entryDate' | 'entryTime' | 'returnDate' | 'name';
type Available = Extract<TravelCoverage, { status: 'available' }>;

const STEPS = ['pets', 'route', 'dates', 'review'] as const;
const STEP_OF: Record<Field, number> = {
  petIds: 0,
  origin: 1,
  destination: 1,
  entryDate: 2,
  entryTime: 2,
  returnDate: 2,
  name: 3,
};
export const FIELD_IDS: Record<Field, string> = {
  petIds: 'trip-pets',
  origin: 'trip-origin',
  destination: 'trip-destination',
  entryDate: 'trip-entry-date',
  entryTime: 'trip-entry-time',
  returnDate: 'trip-return-date',
  name: 'trip-name',
};
const MAPPED_CODES = [
  'entry_time_required',
  'nonexistent_local_time',
  'date_in_past',
  'out_of_range',
  'date_order',
];

function regionName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function zoneCity(zone: string): string {
  return (zone.split('/').pop() ?? zone).replaceAll('_', ' ');
}

function entryZoneName(
  zone: string,
  lang: string,
  entryDate: string,
): { city: string; zone: string } {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(entryDate)
    ? new Date(`${entryDate}T12:00:00Z`)
    : new Date();
  const { city, short } = zoneName(zone, lang, at);
  return { city, zone: short };
}

function todayIn(zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function fieldOf(path: string): Field | undefined {
  const head = path.split('.')[0] ?? '';
  return head in STEP_OF ? (head as Field) : undefined;
}

function issuesOf(error: unknown): { field: Field; code: string }[] {
  if (!(error instanceof ApiClientError)) return [];
  const raw = error.details?.issues;
  if (!Array.isArray(raw)) return [];
  const out: { field: Field; code: string }[] = [];
  for (const item of raw as { path?: unknown; code?: unknown }[]) {
    const field = fieldOf(
      Array.isArray(item.path)
        ? item.path.join('.')
        : typeof item.path === 'string'
          ? item.path
          : '',
    );
    if (field && typeof item.code === 'string') out.push({ field, code: item.code });
  }
  return out;
}

export interface TripWizardProps {
  mode: 'plan' | 'check';
}

export function TripWizard({ mode }: TripWizardProps): ReactElement {
  const { t: typedT, i18n } = useTranslation();
  const t = typedT as unknown as Translate;
  const lang = i18n.language.startsWith('fr') ? 'fr' : 'en';
  const navigate = useNavigate();
  const editTrip = (useLocation().state as { editTrip?: TravelPlanView } | null)?.editTrip;
  const prefs = usePreferences();
  const pets = useActivePets();
  const coverage = useTravelCoverage();
  const [step, setStep] = useState(0);
  const [petIds, setPetIds] = useState<string[]>(editTrip?.petIds ?? []);
  const [originPick, setOrigin] = useState(editTrip?.origin ?? '');
  // Origin defaults to the profile home country (CL-01) until the user picks one.
  const origin = originPick || (prefs.data?.homeCountry ?? '');
  const [destination, setDestination] = useState(editTrip?.destination ?? '');
  const [direct, setDirect] = useState(editTrip?.directFromOrigin ?? true);
  const [entryDate, setEntryDate] = useState(editTrip?.entryDate ?? '');
  const [entryTime, setEntryTime] = useState(editTrip?.entryTime ?? '');
  const [returnDate, setReturnDate] = useState(editTrip?.returnDate ?? '');
  const [name, setName] = useState(editTrip?.name ?? '');
  const [nameTouched, setNameTouched] = useState(editTrip !== undefined);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [result, setResult] = useState<
    { kind: 'check'; data: TravelCheckResult } | { kind: 'saved'; data: TravelPlanView } | null
  >(null);
  const check = useRunTravelCheck();
  const create = useCreateTravelPlan();
  const update = useUpdateTravelPlan();
  const key = useIdempotencyKey();
  const headingRef = useRef<HTMLDivElement>(null);
  const cov: Available | null = coverage.data?.status === 'available' ? coverage.data : null;

  const dest = cov?.destinations.find((d) => d.code === destination);
  const selectedSpecies = (pets.data?.items ?? [])
    .filter((p) => petIds.includes(p.petId))
    .map((p) => p.species);
  const echApplies =
    dest?.echinococcus === true &&
    selectedSpecies.some((s) => (cov?.echinococcusSpecies as string[]).includes(s));
  const timeRequired = echApplies && !direct;
  const zone = dest?.zone ?? '';
  const timeZone = prefs.data?.timeZone ?? 'UTC';

  const countries = useMemo(() => {
    const all = [...COUNTRY_CODES, 'GB-NIR'] as string[];
    const sorted = (codes: string[]): { code: string; name: string }[] =>
      codes
        .map((code) => ({ code, name: regionName(code, lang) }))
        .sort((a, b) => a.name.localeCompare(b.name, lang));
    const covered = new Set(cov?.destinations.map((d) => d.code) ?? []);
    return {
      origins: sorted(
        [...new Set([...(cov?.origins ?? []), ...COUNTRY_CODES])].filter((c) => c !== 'GB-NIR'),
      ),
      covered: sorted([...covered]),
      other: sorted(all.filter((c) => !covered.has(c))),
    };
  }, [cov, lang]);

  const defaultName = destination
    ? `${regionName(destination, lang)} ${new Intl.DateTimeFormat(lang, {
        month: 'long',
        year: 'numeric',
      }).format(entryDate ? new Date(`${entryDate}T12:00:00Z`) : new Date())}`
    : '';
  const shownName = nameTouched ? name : defaultName;

  const changed = (): void => {
    key.reset();
    setFormError(null);
    setResult(null);
    check.reset();
    create.reset();
  };

  function buildInput(): TravelCheckInput {
    const base: TravelCheckInput = {
      petIds,
      origin,
      destination,
      entryDate,
      entryTime: echApplies && entryTime !== '' ? entryTime : null,
      returnDate: returnDate === '' ? null : returnDate,
    };
    if (dest?.echinococcus) base.directFromOrigin = direct;
    return base;
  }

  /** Client validation with the shared schemas (same rules as the server). */
  function validate(input: TravelCheckInput, withName: boolean): Partial<Record<Field, string>> {
    const found: Partial<Record<Field, string>> = {};
    const add = (field: Field, code: string): void => {
      found[field] ??= code;
    };
    if (petIds.length === 0) add('petIds', 'required');
    if (origin === '') add('origin', 'required');
    if (destination === '') add('destination', 'required');
    if (entryDate === '') add('entryDate', 'required');
    if (timeRequired && entryTime === '') add('entryTime', 'entry_time_required');
    if (withName && shownName.trim() === '') add('name', 'required');
    const schema = withName ? TravelPlanInputSchema : TravelCheckInputSchema;
    const parsed = schema.safeParse(withName ? { ...input, name: shownName } : input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = fieldOf(issue.path.join('.'));
        const params = (issue as { params?: { code?: string } }).params;
        if (field) add(field, params?.code ?? issue.code);
      }
    }
    if (entryDate !== '' && z.iso.date().safeParse(entryDate).success) {
      const ctx = {
        addIssue: (i: { path?: PropertyKey[]; params?: { code?: string } }): void => {
          add('entryDate', i.params?.code ?? 'out_of_range');
        },
      } as unknown as z.RefinementCtx;
      refineTravelDatesAgainstToday({ entryDate }, todayIn(timeZone), ctx);
    }
    return found;
  }

  const messageOf = (code: string): string =>
    MAPPED_CODES.includes(code) || code === 'required'
      ? t(`travel:errors.${code}`)
      : t('travel:errors.check');

  function show(found: Partial<Record<Field, string>>): void {
    setErrors(found);
    setFocusSignal((n) => n + 1);
    const first = (Object.keys(found) as Field[]).sort((a, b) => STEP_OF[a] - STEP_OF[b])[0];
    if (first !== undefined) setStep(STEP_OF[first]);
  }

  const summary: FormErrorItem[] = (Object.keys(errors) as Field[]).map((f) => ({
    fieldId: FIELD_IDS[f],
    message:
      f === 'petIds' && errors[f] === 'required'
        ? t('travel:wizard.fields.petsHint', { max: TRAVEL_LIMITS.petsPerTrip })
        : f === 'petIds' && errors[f] === 'too_many'
          ? t('travel:wizard.fields.petsTooMany', { max: TRAVEL_LIMITS.petsPerTrip })
          : messageOf(errors[f] ?? ''),
  }));
  const fieldError = (f: Field): string | undefined =>
    errors[f] === undefined
      ? undefined
      : (summary.find((s) => s.fieldId === FIELD_IDS[f])?.message as string);

  function next(): void {
    const found = validate(buildInput(), false);
    const here = Object.fromEntries(
      (Object.keys(found) as Field[]).filter((f) => STEP_OF[f] <= step).map((f) => [f, found[f]]),
    ) as Partial<Record<Field, string>>;
    if (Object.keys(here).length > 0) return show(here);
    setErrors({});
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
    headingRef.current?.focus();
  }

  async function submit(save: boolean): Promise<void> {
    const input = buildInput();
    const found = validate(input, save);
    if (Object.keys(found).length > 0) return show(found);
    setErrors({});
    setFormError(null);
    try {
      if (save) {
        const planInput = { ...input, name: shownName.trim() };
        if (editTrip) {
          const plan = await update.mutateAsync({
            tripId: editTrip.tripId,
            version: editTrip.version,
            input: planInput,
          });
          void navigate(`/app/trips/${plan.tripId}`);
          return;
        }
        const plan = await create.mutateAsync({ input: planInput, idempotencyKey: key.current() });
        key.reset();
        setResult({ kind: 'saved', data: plan });
      } else {
        setResult({ kind: 'check', data: await check.mutateAsync(input) });
      }
    } catch (error) {
      const issues = issuesOf(error);
      if (issues.length > 0) {
        const mapped: Partial<Record<Field, string>> = {};
        for (const i of issues) mapped[i.field] ??= i.code;
        return show(mapped);
      }
      setFormError(
        error instanceof ApiClientError && error.status === 429
          ? t('travel:errors.rateLimited')
          : travelPlanConflict(error)
            ? t('travel:errors.conflict')
            : travelConflictReason(error) === 'trip_past'
              ? t('travel:errors.trip_past')
              : error instanceof ApiClientError && error.status === 409
                ? t('travel:errors.conflict')
                : t(save ? 'travel:errors.save' : 'travel:errors.check'),
      );
    }
  }

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (step < STEPS.length - 1) next();
  };

  const title = t(mode === 'check' ? 'travel:wizard.quickTitle' : 'travel:wizard.title');
  const busy = check.isPending || create.isPending || update.isPending;

  if (pets.isPending || coverage.isPending) {
    return (
      <section aria-busy="true">
        <PageHeading>{title}</PageHeading>
        <Skeleton label={t('travel:loading')} />
        <p className="sr-only" role="status">
          {t('travel:loading')}
        </p>
      </section>
    );
  }
  if (pets.isError || coverage.isError) {
    return (
      <section>
        <PageHeading>{title}</PageHeading>
        <Alert tone="danger">
          <p>{t('travel:errors.load')}</p>
          <Button
            variant="secondary"
            onClick={() => void Promise.all([pets.refetch(), coverage.refetch()])}
          >
            {t('travel:retry')}
          </Button>
        </Alert>
      </section>
    );
  }
  if (coverage.data.status === 'rules_unavailable') {
    return (
      <section>
        <PageHeading>{title}</PageHeading>
        <Alert tone="warning" title={t('travel:rulesUnavailable.title')}>
          {t('travel:rulesUnavailable.body')}
        </Alert>
      </section>
    );
  }
  const petItems = pets.data.items;
  if (petItems.length === 0) {
    return (
      <section>
        <PageHeading>{title}</PageHeading>
        <Alert tone="info">
          <Link className="travel-target" to="/app/pets/new">
            {t('travel:errors.noPets')}
          </Link>
        </Alert>
      </section>
    );
  }

  const stepLabels = STEPS.map((id, i) => ({
    id,
    label: t(`travel:wizard.steps.${id}`),
    stateText: i < step ? '✓' : i === step ? '•' : '',
  }));
  const maxPets = TRAVEL_LIMITS.petsPerTrip;
  const timeFieldShown = echApplies;

  return (
    <section>
      <PageHeading>{title}</PageHeading>
      {mode === 'check' ? <p>{t('travel:wizard.quickIntro')}</p> : null}
      <Stepper
        steps={stepLabels}
        current={step}
        label={t('travel:wizard.stepsLabel')}
        onSelect={(i) => setStep(i)}
      />
      <div ref={headingRef} tabIndex={-1} aria-live="polite">
        <p>
          {t('travel:wizard.stepOf', {
            current: step + 1,
            total: STEPS.length,
            name: t(`travel:wizard.steps.${STEPS[step] ?? 'pets'}`),
          })}
        </p>
      </div>
      <FormErrorSummary
        title={t('travel:errors.check')}
        errors={summary}
        focusSignal={focusSignal}
      />
      <form noValidate onSubmit={onSubmit}>
        {step === 0 ? (
          <fieldset id={FIELD_IDS.petIds} tabIndex={-1}>
            <legend>{t('travel:wizard.fields.pets')}</legend>
            <p>{t('travel:wizard.fields.petsHint', { max: maxPets })}</p>
            {petItems.map((p) => (
              <Checkbox
                key={p.petId}
                label={p.name}
                checked={petIds.includes(p.petId)}
                onChange={(e) => {
                  if (e.target.checked && petIds.length >= maxPets) {
                    // Never drop a tick silently: the 11th pet is refused with a visible message.
                    setErrors((cur) => ({ ...cur, petIds: 'too_many' }));
                    return;
                  }
                  changed();
                  setErrors(({ petIds: _cleared, ...rest }) => rest);
                  setPetIds((cur) =>
                    e.target.checked ? [...cur, p.petId] : cur.filter((x) => x !== p.petId),
                  );
                }}
              />
            ))}
            {fieldError('petIds') ? (
              <p className="ui-field__error" role="alert">
                {fieldError('petIds')}
              </p>
            ) : null}
          </fieldset>
        ) : null}

        {step === 1 ? (
          <>
            <Select
              id={FIELD_IDS.origin}
              label={t('travel:wizard.fields.origin')}
              value={origin}
              error={fieldError('origin')}
              onChange={(e) => {
                changed();
                setOrigin(e.target.value);
              }}
            >
              <option value="" />
              {countries.origins.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select
              id={FIELD_IDS.destination}
              label={t('travel:wizard.fields.destination')}
              value={destination}
              error={fieldError('destination')}
              onChange={(e) => {
                changed();
                setDestination(e.target.value);
              }}
            >
              <option value="" />
              <optgroup label={t('travel:notCovered.covered')}>
                {countries.covered.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t('travel:notCovered.option')}>
                {countries.other.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            </Select>
            {destination !== '' && !dest ? <NotCovered link={cov?.notCoveredLink} /> : null}
            {dest?.echinococcus ? (
              <Checkbox
                label={t('travel:wizard.fields.directFromOrigin')}
                hint={t('travel:wizard.fields.directFromOriginHint')}
                checked={direct}
                onChange={(e) => {
                  changed();
                  setDirect(e.target.checked);
                }}
              />
            ) : null}
          </>
        ) : null}

        {step === 2 ? (
          <>
            <TextField
              id={FIELD_IDS.entryDate}
              type="date"
              label={t('travel:wizard.fields.entryDate')}
              value={entryDate}
              error={fieldError('entryDate')}
              onChange={(e) => {
                changed();
                setEntryDate(e.target.value);
              }}
            />
            {timeFieldShown ? (
              <TimeField
                id={FIELD_IDS.entryTime}
                label={t('travel:wizard.fields.entryTime')}
                hint={`${t('travel:wizard.fields.entryTimeHint', {
                  zone: t('travel:wizard.zoneLabel', entryZoneName(zone, lang, entryDate)),
                })}${timeRequired ? ` ${t('travel:wizard.fields.entryTimeRequired')}` : ''}`}
                value={entryTime}
                required={timeRequired}
                error={fieldError('entryTime')}
                onChange={(e) => {
                  changed();
                  setEntryTime(e.target.value);
                }}
              />
            ) : null}
            <TextField
              id={FIELD_IDS.returnDate}
              type="date"
              label={t('travel:wizard.fields.returnDate')}
              value={returnDate}
              error={fieldError('returnDate')}
              onChange={(e) => {
                changed();
                setReturnDate(e.target.value);
              }}
            />
          </>
        ) : null}

        {step === 3 ? (
          <>
            <p>
              {t('travel:wizard.reviewSummary', {
                pets: petIds.length,
                origin: regionName(origin, lang),
                destination: regionName(destination, lang),
                entryDate,
              })}
              {timeFieldShown && entryTime !== '' ? (
                <>
                  {' '}
                  <ZoneLabel value={entryTime} zone={zoneCity(zone)} />
                </>
              ) : null}
            </p>
            {mode === 'plan' ? (
              <TextField
                id={FIELD_IDS.name}
                label={t('travel:wizard.fields.name')}
                hint={t('travel:wizard.fields.nameHint')}
                value={shownName}
                maxLength={80}
                error={fieldError('name')}
                onChange={(e) => {
                  changed();
                  setNameTouched(true);
                  setName(e.target.value);
                }}
              />
            ) : null}
          </>
        ) : null}

        {formError ? <Alert tone="danger">{formError}</Alert> : null}

        <div className="trip-wizard__actions">
          {step > 0 ? (
            <Button variant="secondary" onClick={() => setStep((s) => s - 1)}>
              {t('travel:wizard.back')}
            </Button>
          ) : null}
          {step < STEPS.length - 1 ? (
            <Button type="submit">{t('travel:wizard.next')}</Button>
          ) : (
            <>
              <Button
                variant="secondary"
                loading={check.isPending}
                loadingLabel={t('travel:wizard.checking')}
                disabled={busy}
                onClick={() => void submit(false)}
              >
                {t('travel:wizard.check')}
              </Button>
              {mode === 'plan' ? (
                <Button
                  loading={create.isPending || update.isPending}
                  loadingLabel={t('travel:wizard.saving')}
                  disabled={busy}
                  onClick={() => void submit(true)}
                >
                  {t('travel:wizard.save')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </form>

      <div aria-live="polite">
        {result ? (
          <ResultView
            result={result.kind === 'saved' ? result.data.result : result.data}
            saved={result.kind === 'saved' ? result.data : null}
            coverageLink={cov?.notCoveredLink}
            t={t}
            showSaveHint={mode === 'check'}
            petNames={Object.fromEntries(petItems.map((p) => [p.petId, p.name]))}
          />
        ) : null}
      </div>
    </section>
  );
}

// Result of a check or a save, rendered by the checklist component (T024).
function ResultView({
  result,
  saved,
  coverageLink,
  t,
  showSaveHint,
  petNames,
}: {
  result: TravelCheckResult;
  saved: TravelPlanView | null;
  coverageLink: { label: string; url: string } | undefined;
  t: Translate;
  showSaveHint: boolean;
  petNames: Record<string, string>;
}): ReactElement {
  return (
    <section aria-labelledby="trip-result-title">
      <h2 id="trip-result-title">{t('travel:result.title')}</h2>
      {saved ? (
        <Alert tone="success">
          {t('travel:wizard.saved')}{' '}
          <Link className="travel-target" to={`/app/trips/${saved.tripId}`}>
            {saved.name}
          </Link>
        </Alert>
      ) : null}
      {result.overall === 'not_covered' ? (
        <NotCovered link={result.notCoveredLink ?? coverageLink} />
      ) : (
        <TripChecklist result={result} petNames={petNames} />
      )}
      {showSaveHint ? (
        <p>
          {t('travel:result.saveHint')}{' '}
          <Link className="travel-target" to="/app/trips/new">
            {t('travel:wizard.title')}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
