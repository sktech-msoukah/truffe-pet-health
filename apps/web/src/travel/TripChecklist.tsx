// Trip checklist [US-052] [US-053] [FR-160] [FR-161] [FR-162] [FR-163] [FR-166] [FR-170] [NFR-022]
// (CL-05, CL-10, CL-13, CL-14): overall result with DISC-4, trip-level and per-pet items, national notes,
// "not covered" and "rules unavailable" states.
import '../styles/rules.css';
import type { StoredCheckResult, TravelCheckResult } from '@truffe-pet-health/shared/api/travel';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Alert } from '../components/ui/Alert.tsx';
import { OverallBadge } from '../components/ui/OverallBadge.tsx';
import { Disc4 } from '../rules/Disc4.tsx';
import { ChecklistItems } from './ChecklistItem.tsx';
import type { Translate } from './DeadlineText.tsx';
import { NationalNotes } from './NationalNotes.tsx';
import '../styles/travel.css';

export interface TripChecklistProps {
  result: TravelCheckResult | StoredCheckResult;
  /** Pet names by id (results carry ids only). */
  petNames?: Readonly<Record<string, string>>;
  /** Level of the section heading (pet headings are one level lower). Default 2. */
  headingLevel?: 2 | 3;
  className?: string;
}

export function TripChecklist({
  result,
  petNames,
  headingLevel = 2,
  className,
}: TripChecklistProps): ReactElement {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const user = useUserFormat();
  const Heading = `h${headingLevel}` as const;
  const PetHeading = `h${headingLevel + 1}` as 'h3' | 'h4';
  const classes = ['trip-checklist', className].filter(Boolean).join(' ');

  if (result.reason === 'rules_unavailable') {
    return (
      <section className={classes} aria-labelledby="trip-result-title">
        <Heading id="trip-result-title">{t('result.title')}</Heading>
        <Alert tone="warning" title={t('rulesUnavailable.title')}>
          {t('rulesUnavailable.body')}
        </Alert>
      </section>
    );
  }

  const zone = result.entry?.zone;
  const overallLabel = t(`overall.${result.overall}`);
  const petNamesByNote: Record<string, string[]> = {};
  for (const pet of result.pets)
    for (const id of pet.nationalNoteIds ?? [])
      (petNamesByNote[id] ??= []).push(petNames?.[pet.petId] ?? '');
  for (const id of Object.keys(petNamesByNote))
    petNamesByNote[id] = (petNamesByNote[id] ?? []).filter(Boolean);

  return (
    <section className={classes} aria-labelledby="trip-result-title">
      <Heading id="trip-result-title">{t('result.title')}</Heading>
      <p aria-live="polite" className="trip-checklist__overall">
        <OverallBadge status={result.overall} label={overallLabel} />
      </p>
      <p className="trip-checklist__meta">
        {t('result.evaluatedAt', { date: user.formatDateTime(result.evaluatedAt) })}
      </p>

      {result.overall === 'not_covered' ? (
        <Alert tone="info" title={t('notCovered.title')}>
          <p>{t('notCovered.body')}</p>
          {result.notCoveredLink ? (
            <a
              className="travel-target"
              href={result.notCoveredLink.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('notCovered.link')}
            </a>
          ) : null}
        </Alert>
      ) : null}

      {result.tripItems.length > 0 ? (
        <div className="trip-checklist__trip">
          <PetHeading>{t('result.tripItems')}</PetHeading>
          <ChecklistItems items={result.tripItems} label={t('result.tripItems')} zone={zone} />
        </div>
      ) : null}

      {result.pets.map((pet) => {
        const name = petNames?.[pet.petId];
        const title = name ? t('result.pet', { name }) : t('result.items');
        return (
          <div key={pet.petId} className="trip-checklist__pet">
            <PetHeading>{title}</PetHeading>
            <p>
              <OverallBadge status={pet.overall} label={t(`overall.${pet.overall}`)} />
            </p>
            <ChecklistItems items={pet.items} label={title} petId={pet.petId} zone={zone} />
          </div>
        );
      })}

      <NationalNotes
        notes={result.nationalNotes}
        petNamesByNote={petNamesByNote}
        headingLevel={headingLevel}
      />

      {result.rules && result.overall !== 'not_covered' ? (
        <Disc4
          rules={{
            version: result.rules.version,
            lastVerifiedOn: result.rules.lastVerifiedOn,
            selection: result.rules.selection,
          }}
          headingLevel={headingLevel}
        />
      ) : null}
    </section>
  );
}
