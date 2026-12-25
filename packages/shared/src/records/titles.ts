// Timeline title and subtitle per category (CL-12). Returns a catalogue reference: user texts (product,
// medication, condition name, reason) travel as params and are never translated. Catalogue keys live in
// `records.title.*` of the i18n catalogues (T006).
import type { HealthRecordCategory } from '../model/keys.ts';

export interface TextRef {
  readonly key: string;
  readonly params?: Readonly<Record<string, string>>;
}

/** Subset of a record view needed for titles. */
export interface TitledRecord {
  readonly category: HealthRecordCategory;
  readonly valences?: readonly string[] | undefined;
  readonly otherLabel?: string | undefined;
  readonly product?: string | undefined;
  readonly medication?: string | undefined;
  readonly antiparasiticType?: string | undefined;
  readonly visitType?: string | undefined;
  readonly reason?: string | undefined;
  readonly name?: string | undefined;
  readonly conditionType?: string | undefined;
  readonly vetName?: string | undefined;
  readonly clinic?: string | undefined;
}

function has(v: string | undefined): v is string {
  return v !== undefined && v.trim() !== '';
}

function ref(key: string, params: Record<string, string | undefined> = {}): TextRef {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined) clean[k] = v;
  return Object.keys(clean).length > 0 ? { key, params: clean } : { key };
}

/** Comma-joined valence codes (the UI maps codes to labels). */
function valenceList(r: TitledRecord): string {
  return (r.valences ?? []).join(',');
}

export function recordTitle(r: TitledRecord): TextRef {
  switch (r.category) {
    case 'vaccination':
      return has(r.product)
        ? ref('records.title.vaccination.product', { product: r.product })
        : ref('records.title.vaccination.valences', { valences: valenceList(r) });
    case 'antiparasitic':
      return has(r.product)
        ? ref('records.title.antiparasitic.product', {
            product: r.product,
            type: r.antiparasiticType,
          })
        : ref('records.title.antiparasitic.type', { type: r.antiparasiticType });
    case 'medication':
      return ref('records.title.medication', { medication: r.medication });
    case 'visit':
      return has(r.reason)
        ? ref('records.title.visit.reason', { visitType: r.visitType, reason: r.reason })
        : ref('records.title.visit.type', { visitType: r.visitType });
    case 'condition':
      return ref('records.title.condition', { name: r.name, conditionType: r.conditionType });
  }
}

export function recordSubtitle(r: TitledRecord): TextRef | undefined {
  switch (r.category) {
    case 'vaccination':
      return has(r.product) && (r.valences?.length ?? 0) > 0
        ? ref('records.subtitle.valences', { valences: valenceList(r) })
        : vetSubtitle(r);
    case 'antiparasitic':
      return has(r.product)
        ? ref('records.subtitle.type', { type: r.antiparasiticType })
        : vetSubtitle(r);
    case 'medication':
      return undefined;
    case 'visit':
      return vetSubtitle(r);
    case 'condition':
      return ref('records.subtitle.conditionType', { conditionType: r.conditionType });
  }
}

function vetSubtitle(r: TitledRecord): TextRef | undefined {
  if (has(r.vetName) && has(r.clinic))
    return ref('records.subtitle.vetClinic', { vetName: r.vetName, clinic: r.clinic });
  if (has(r.vetName)) return ref('records.subtitle.vet', { vetName: r.vetName });
  if (has(r.clinic)) return ref('records.subtitle.clinic', { clinic: r.clinic });
  return undefined;
}
