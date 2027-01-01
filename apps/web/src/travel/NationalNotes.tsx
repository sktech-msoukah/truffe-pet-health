// National notes [US-053] [FR-166] (CL-10): shown as "information, not evaluated", apart from the result.
import type { TravelCheckResult } from '@truffe-pet-health/shared/api/travel';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert.tsx';
import type { Translate } from './DeadlineText.tsx';
import '../styles/travel.css';

export type NationalNote = TravelCheckResult['nationalNotes'][number];

export interface NationalNotesProps {
  notes: readonly NationalNote[];
  /** Names of the pets a note concerns, by `noteId` (optional). */
  petNamesByNote?: Readonly<Record<string, readonly string[]>>;
  headingLevel?: 2 | 3 | 4;
}

export function NationalNotes({
  notes,
  petNamesByNote,
  headingLevel = 3,
}: NationalNotesProps): ReactElement | null {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  if (notes.length === 0) return null;
  const Heading = `h${headingLevel}` as const;
  return (
    <section className="trip-notes" aria-labelledby="trip-notes-title">
      <Heading id="trip-notes-title">{t('notes.title')}</Heading>
      <Alert tone="info" role="note">
        {t('notes.body')}
      </Alert>
      <ul>
        {notes.map((note) => (
          <li key={note.noteId}>
            <p>{note.text}</p>
            <p>{t('notes.legalBasis', { basis: note.legalBasis })}</p>
            {(petNamesByNote?.[note.noteId] ?? []).map((name) => (
              <p key={name}>{t('notes.forPet', { name })}</p>
            ))}
            {note.link ? (
              <p>
                <a
                  className="travel-target"
                  href={note.link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('notes.link')}
                </a>
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
