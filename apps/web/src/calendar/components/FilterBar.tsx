// Filter bar [US-031] [FR-085]: pets and categories, saved per user through `/v1/calendar/filter`.
// An empty list means "all". Native checkboxes in fieldsets inside a disclosure.
import {
  type CalendarFilterInput,
  type ReminderCategoryValue,
} from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, PetColourDot, REMINDER_CATEGORIES } from '../../components/ui/index.ts';

export interface FilterPet {
  petId: string;
  name: string;
  colour: number;
}

export interface FilterBarProps {
  pets: readonly FilterPet[];
  filter: CalendarFilterInput;
  onChange: (filter: CalendarFilterInput) => void;
  saveFailed?: boolean;
  /** False while the pets are loading: the "no active pet" message waits. */
  petsLoaded?: boolean;
}

/** Toggles one value of an "empty means all" list; selecting every value collapses back to "all". */
export function toggleSelection<T extends string>(
  current: readonly T[],
  all: readonly T[],
  value: T,
): T[] {
  const effective = current.length === 0 ? [...all] : [...current];
  const next = effective.includes(value)
    ? effective.filter((v) => v !== value)
    : [...effective, value];
  return next.length === all.length || next.length === 0 ? [] : next;
}

export function FilterBar({
  pets,
  filter,
  onChange,
  saveFailed = false,
  petsLoaded = true,
}: FilterBarProps): ReactElement {
  const { t } = useTranslation('calendar');
  const active = (filter.petIds.length > 0 ? 1 : 0) + (filter.categories.length > 0 ? 1 : 0);
  const petIds = pets.map((p) => p.petId);
  const categories: readonly ReminderCategoryValue[] = REMINDER_CATEGORIES;
  return (
    <details className="calendar-filter">
      <summary className="calendar-filter__summary">
        {t('filters.title')}
        {active > 0 ? (
          <span className="calendar-filter__count">
            {' '}
            ({t('filters.active', { count: active })})
          </span>
        ) : null}
      </summary>
      <div className="calendar-filter__body">
        <fieldset className="calendar-filter__group">
          <legend>{t('filters.pets')}</legend>
          {petsLoaded && pets.length === 0 ? <p>{t('filters.noPets')}</p> : null}
          {pets.map((pet) => (
            <Checkbox
              key={pet.petId}
              label={
                <span className="calendar-filter__label">
                  <PetColourDot index={pet.colour} />
                  {pet.name}
                </span>
              }
              checked={filter.petIds.length === 0 || filter.petIds.includes(pet.petId)}
              onChange={() => {
                onChange({
                  ...filter,
                  petIds: toggleSelection(filter.petIds, petIds, pet.petId),
                });
              }}
            />
          ))}
        </fieldset>
        <fieldset className="calendar-filter__group">
          <legend>{t('filters.categories')}</legend>
          {categories.map((category) => (
            <Checkbox
              key={category}
              label={t(`category.${category}`)}
              checked={filter.categories.length === 0 || filter.categories.includes(category)}
              onChange={() => {
                onChange({
                  ...filter,
                  categories: toggleSelection(filter.categories, categories, category),
                });
              }}
            />
          ))}
        </fieldset>
        <Button
          variant="secondary"
          disabled={active === 0}
          onClick={() => {
            onChange({ petIds: [], categories: [] });
          }}
        >
          {t('filters.reset')}
        </Button>
        {saveFailed ? (
          <p role="alert" className="calendar-filter__error">
            {t('filters.saveFailed')}
          </p>
        ) : null}
      </div>
    </details>
  );
}
