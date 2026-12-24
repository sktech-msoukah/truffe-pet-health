// Identification rules (CL-05) [FR-049] [FR-052].
import { normaliseIdNumber } from '../model/keys.ts';
import { PETS_RULE_PARAMS } from './rule-params.ts';

export { normaliseIdNumber };

export type TattooEuStatus = 'accepted' | 'accepted_if_legible' | 'not_accepted' | 'date_needed';

const ISO_MICROCHIP = /^[0-9]{15}$/;

/** ISO 11784/11785 microchip: exactly 15 digits once normalised. */
export function isIsoMicrochip(number: string): boolean {
  return ISO_MICROCHIP.test(normaliseIdNumber(number));
}

/**
 * EU acceptance of a tattoo from its application date (cut-off from rule-params, provisional).
 * date < cut-off: accepted when the tattoo is confirmed legible, else accepted_if_legible; date >= cut-off: not accepted.
 */
export function tattooEuStatus(
  date: string | null | undefined,
  legible: boolean | null | undefined,
): TattooEuStatus {
  if (date === null || date === undefined || date === '') return 'date_needed';
  if (date >= PETS_RULE_PARAMS.tattooCutoffDate) return 'not_accepted';
  return legible === true ? 'accepted' : 'accepted_if_legible';
}

export interface IdentificationStatusValue {
  isoCompliant: boolean;
  tattooEu?: TattooEuStatus;
  provisional?: boolean;
}

/** Derived status shown on the profile. `isoCompliant` is only meaningful for microchips. */
export function identificationStatus(input: {
  type: 'microchip' | 'tattoo';
  number: string;
  date?: string | null | undefined;
  legible?: boolean | null | undefined;
}): IdentificationStatusValue {
  if (input.type === 'microchip') return { isoCompliant: isIsoMicrochip(input.number) };
  return {
    isoCompliant: false,
    tattooEu: tattooEuStatus(input.date, input.legible),
    provisional: PETS_RULE_PARAMS.provisional,
  };
}
