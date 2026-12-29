// RULE-NAT-x national notes: information for the destination, never evaluated [FR-169].
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import type { TravelNationalNote } from './types.ts';

export function nationalNotesFor(
  notes: RulesVersionContent['nationalNotes'],
  destination: string,
): TravelNationalNote[] {
  return notes
    .filter((n) => n.destination === destination)
    .map((n) => ({
      noteId: n.noteId,
      destination: n.destination,
      text: { fr: n.text.fr, en: n.text.en },
      legalBasis: { fr: n.legalBasis.fr, en: n.legalBasis.en },
    }));
}
