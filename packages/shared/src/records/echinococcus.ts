// FR-069 / CL-07: only an echinococcus treatment administered AND recorded by a vet, with time, vet name and
// clinic, counts for travel. 010 reads this predicate.

export interface EchinococcusRecordLike {
  type?: string | undefined;
  administeredBy?: string | undefined;
  time?: string | undefined;
  vetName?: string | undefined;
  clinic?: string | undefined;
}

const present = (v: string | undefined): boolean => typeof v === 'string' && v.trim() !== '';

export function echinococcusCountsForTravel(record: EchinococcusRecordLike): boolean {
  return (
    record.type === 'echinococcus' &&
    record.administeredBy === 'vet' &&
    present(record.time) &&
    present(record.vetName) &&
    present(record.clinic)
  );
}
