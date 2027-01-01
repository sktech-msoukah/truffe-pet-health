/**
 * Deterministic specification of the synthetic NFR-026 benchmark set (011 T040, CL-19) [NFR-026].
 * Everything here is fictitious: names, clinics, products, batch numbers, chip numbers (999 prefix), addresses, phones and
 * e-mails (`.invalid`). One spec drives both the renderer (`make-set.ts`) and the ground truth (`make-truth.ts`), so what is
 * printed and what is expected cannot drift apart. No real person or pet data, no network, no randomness beyond the seed.
 */

export type Language = 'fr' | 'de' | 'it' | 'es' | 'nl';
export type Tag =
  | 'passport_legacy'
  | 'passport_2'
  | 'vaccination_booklet'
  | 'prescription'
  | 'handwriting'
  | 'stamp';
export type Layout = 'passport_legacy' | 'passport_2' | 'booklet' | 'prescription';
export type RecordType = 'identification' | 'rabies_vaccination' | 'vaccination' | 'prescription';

export interface PrintedRow {
  label: string;
  value: string;
  hand: boolean;
  owner: boolean;
}
export interface SpecRecord {
  recordType: RecordType;
  fields: Record<string, string>;
}
export interface DocSpec {
  file: string;
  language: Language;
  layout: Layout;
  format: 'pdf' | 'png';
  tags: Tag[];
  title: string;
  rows: PrintedRow[];
  stamp?: string;
  ownerStrings: string[];
  records: SpecRecord[];
}

interface Words {
  passport: string;
  booklet: string;
  prescription: string;
  chip: string;
  name: string;
  species: string;
  rabies: string;
  vaccine: string;
  product: string;
  batch: string;
  date: string;
  validUntil: string;
  vet: string;
  clinic: string;
  owner: string;
  address: string;
  phone: string;
  email: string;
  medication: string;
  prescriber: string;
  dog: string;
  cat: string;
  sep: string;
}

export const WORDS: Record<Language, Words> = {
  fr: {
    passport: 'PASSEPORT POUR ANIMAUX DE COMPAGNIE',
    booklet: 'CARNET DE VACCINATION',
    prescription: 'ORDONNANCE VETERINAIRE',
    chip: 'Numero de puce',
    name: 'Nom',
    species: 'Espece',
    rabies: 'Vaccination antirabique',
    vaccine: 'Vaccination',
    product: 'Vaccin',
    batch: 'Lot',
    date: 'Date',
    validUntil: "Valable jusqu'au",
    vet: 'Veterinaire',
    clinic: 'Clinique',
    owner: 'Proprietaire',
    address: 'Adresse',
    phone: 'Telephone',
    email: 'Courriel',
    medication: 'Medicament',
    prescriber: 'Prescripteur',
    dog: 'Chien',
    cat: 'Chat',
    sep: '/',
  },
  de: {
    passport: 'HEIMTIERAUSWEIS',
    booklet: 'IMPFPASS',
    prescription: 'TIERAERZTLICHES REZEPT',
    chip: 'Mikrochip-Nummer',
    name: 'Name',
    species: 'Tierart',
    rabies: 'Tollwutimpfung',
    vaccine: 'Impfung',
    product: 'Impfstoff',
    batch: 'Charge',
    date: 'Datum',
    validUntil: 'Gueltig bis',
    vet: 'Tierarzt',
    clinic: 'Praxis',
    owner: 'Halter',
    address: 'Anschrift',
    phone: 'Telefon',
    email: 'E-Mail',
    medication: 'Medikament',
    prescriber: 'Verschrieben von',
    dog: 'Hund',
    cat: 'Katze',
    sep: '.',
  },
  it: {
    passport: 'PASSAPORTO PER ANIMALI DA COMPAGNIA',
    booklet: 'LIBRETTO DELLE VACCINAZIONI',
    prescription: 'RICETTA VETERINARIA',
    chip: 'Numero del microchip',
    name: 'Nome',
    species: 'Specie',
    rabies: 'Vaccinazione antirabbica',
    vaccine: 'Vaccinazione',
    product: 'Vaccino',
    batch: 'Lotto',
    date: 'Data',
    validUntil: 'Valido fino al',
    vet: 'Veterinario',
    clinic: 'Clinica',
    owner: 'Proprietario',
    address: 'Indirizzo',
    phone: 'Telefono',
    email: 'E-mail',
    medication: 'Farmaco',
    prescriber: 'Prescritto da',
    dog: 'Cane',
    cat: 'Gatto',
    sep: '/',
  },
  es: {
    passport: 'PASAPORTE PARA ANIMALES DE COMPANIA',
    booklet: 'CARTILLA DE VACUNACION',
    prescription: 'RECETA VETERINARIA',
    chip: 'Numero de microchip',
    name: 'Nombre',
    species: 'Especie',
    rabies: 'Vacunacion antirrabica',
    vaccine: 'Vacunacion',
    product: 'Vacuna',
    batch: 'Lote',
    date: 'Fecha',
    validUntil: 'Valida hasta',
    vet: 'Veterinario',
    clinic: 'Clinica',
    owner: 'Propietario',
    address: 'Direccion',
    phone: 'Telefono',
    email: 'Correo',
    medication: 'Medicamento',
    prescriber: 'Prescrito por',
    dog: 'Perro',
    cat: 'Gato',
    sep: '/',
  },
  nl: {
    passport: 'PASPOORT VOOR HUISDIEREN',
    booklet: 'VACCINATIEBOEKJE',
    prescription: 'DIERENARTSRECEPT',
    chip: 'Chipnummer',
    name: 'Naam',
    species: 'Soort',
    rabies: 'Rabiesvaccinatie',
    vaccine: 'Vaccinatie',
    product: 'Vaccin',
    batch: 'Partij',
    date: 'Datum',
    validUntil: 'Geldig tot',
    vet: 'Dierenarts',
    clinic: 'Praktijk',
    owner: 'Eigenaar',
    address: 'Adres',
    phone: 'Telefoon',
    email: 'E-mail',
    medication: 'Middel',
    prescriber: 'Voorgeschreven door',
    dog: 'Hond',
    cat: 'Kat',
    sep: '-',
  },
};

/** Seeded PRNG (mulberry32): the same seed always yields the same set. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PET_NAMES = ['Mirelle', 'Tobiasz', 'Quenby', 'Oriel', 'Fenwick', 'Lumi', 'Barnabe', 'Sorrel'];
const OWNER_NAMES = [
  'Zephyrine Quillfeather',
  'Ottmar Brindlewick',
  'Calanthe Moorhollow',
  'Ignatz Fernwhistle',
  'Philomena Tarnbridge',
  'Leopold Ashgrove',
  'Marisol Thistledown',
  'Evert Dunmarrow',
];
const VET_NAMES = [
  'Dr Anselm Vaultier',
  'Dr Brunhild Kestrel',
  'Dr Corvin Meadowsweet',
  'Dr Delphine Oakenshaw',
];
const CLINICS = [
  'Clinique Demo Aurore',
  'Tierklinik Beispiel Nord',
  'Clinica Fittizia Sole',
  'Clinica Ficticia Mar',
  'Dierenkliniek Voorbeeld',
];
const PRODUCTS = ['Vaxirab Demo', 'Rabigard Test', 'Lyssavax Sample', 'Nobirab Exemple'];
const VACCINES = ['Felivax Demo 4', 'Canivax Test 7', 'Polyvax Sample'];
const MEDICATIONS = [
  'Amoxidemo 50 mg',
  'Carprotest 20 mg',
  'Meloxisample 1,5 mg',
  'Prednidemo 5 mg',
];
const STREETS = [
  'rue des Lilas Imaginaires',
  'Musterweg',
  'via Fittizia',
  'calle Ficticia',
  'Voorbeeldstraat',
];

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
const iso = (d: Date): string =>
  `${String(d.getUTCFullYear())}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Printed form of an ISO date in the convention of the language. */
export function printDate(isoDate: string, lang: Language): string {
  const [y, m, d] = isoDate.split('-') as [string, string, string];
  const sep = WORDS[lang].sep;
  return `${d}${sep}${m}${sep}${y}`;
}

const LANGUAGE_PLAN: readonly (readonly [Language, number])[] = [
  ['fr', 12],
  ['de', 6],
  ['it', 5],
  ['es', 5],
  ['nl', 4],
];
const LAYOUTS: readonly Layout[] = ['passport_legacy', 'passport_2', 'booklet', 'prescription'];
const LAYOUT_TAG: Record<Layout, Tag> = {
  passport_legacy: 'passport_legacy',
  passport_2: 'passport_2',
  booklet: 'vaccination_booklet',
  prescription: 'prescription',
};

/** Builds the whole set (32 documents). */
export function buildSpecs(seed = 11): DocSpec[] {
  const rnd = prng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;
  const specs: DocSpec[] = [];
  let index = 0;
  for (const [language, count] of LANGUAGE_PLAN) {
    const w = WORDS[language];
    for (let n = 0; n < count; n += 1, index += 1) {
      const layout = LAYOUTS[index % LAYOUTS.length] as Layout;
      const hand = index % 3 === 1 || (layout === 'prescription' && index % 2 === 0);
      const stamp = index % 3 === 2 || index % 5 === 0;
      const withOwner = layout === 'prescription' || index % 2 === 0;
      const format: 'pdf' | 'png' = index % 5 === 2 ? 'png' : 'pdf';
      const tags: Tag[] = [LAYOUT_TAG[layout]];
      if (hand) tags.push('handwriting');
      if (stamp) tags.push('stamp');

      const petName = pick(PET_NAMES);
      const isCat = rnd() < 0.4;
      const species = isCat ? w.cat : w.dog;
      const chip = `99900${String(Math.floor(rnd() * 1e10)).padStart(10, '0')}`;
      const chipPrinted = `${chip.slice(0, 3)} ${chip.slice(3, 6)} ${chip.slice(6, 9)} ${chip.slice(9, 12)} ${chip.slice(12)}`;
      const start = Date.UTC(
        2022 + Math.floor(rnd() * 4),
        Math.floor(rnd() * 12),
        1 + Math.floor(rnd() * 27),
      );
      const date = iso(new Date(start));
      const until = new Date(start);
      until.setUTCFullYear(until.getUTCFullYear() + (rnd() < 0.3 ? 1 : 3));
      until.setUTCDate(until.getUTCDate() - 1);
      const validUntil = iso(until);
      const product = pick(PRODUCTS);
      const batch = `DEMO-${String.fromCharCode(65 + Math.floor(rnd() * 26))}${String.fromCharCode(65 + Math.floor(rnd() * 26))}-${String(Math.floor(rnd() * 9000) + 1000)}`;
      const vet = pick(VET_NAMES);
      const clinic = CLINICS[
        language === 'fr' ? 0 : ['de', 'it', 'es', 'nl'].indexOf(language) + 1
      ] as string;

      const owner = pick(OWNER_NAMES);
      const address = `${String(1 + Math.floor(rnd() * 98))} ${pick(STREETS)}`;
      const phone = `+00 555 01${String(Math.floor(rnd() * 10000)).padStart(4, '0')}`;
      const email = `${owner.split(' ')[1]?.toLowerCase() ?? 'demo'}@example.invalid`;
      const ownerStrings = withOwner ? [owner, address, phone, email] : [];

      const rows: PrintedRow[] = [];
      const row = (label: string, value: string, isHand: boolean, isOwner = false): void => {
        rows.push({ label, value, hand: isHand, owner: isOwner });
      };
      const records: SpecRecord[] = [];

      if (layout === 'prescription') {
        const medication = pick(MEDICATIONS);
        row(w.date, printDate(date, language), hand);
        row(w.prescriber, vet, hand);
        if (!stamp) row(w.clinic, clinic, false);
        row(w.medication, medication, hand);
        records.push({
          recordType: 'prescription',
          fields: { date, prescriber: vet, clinicName: clinic, medication },
        });
      } else {
        if (layout !== 'booklet') {
          row(w.name, petName, false);
          row(w.species, species, false);
          row(w.chip, chipPrinted, false);
          records.push({
            recordType: 'identification',
            fields: { name: petName, species, identificationNumber: chip },
          });
        }
        if (layout === 'booklet') {
          const vaccineProduct = pick(VACCINES);
          const vaccineBatch = `DEMO-VB-${String(Math.floor(rnd() * 9000) + 1000)}`;
          row(w.vaccine, vaccineProduct, hand);
          row(w.batch, vaccineBatch, hand);
          row(w.date, printDate(date, language), hand);
          records.push({
            recordType: 'vaccination',
            fields: { product: vaccineProduct, batch: vaccineBatch, date },
          });
        }
        row(w.rabies, '', false);
        row(w.product, product, hand);
        row(w.batch, batch, hand);
        row(w.date, printDate(date, language), hand);
        row(w.validUntil, printDate(validUntil, language), hand);
        row(w.vet, vet, hand);
        if (!stamp) row(w.clinic, clinic, false);
        records.push({
          recordType: 'rabies_vaccination',
          fields: { product, batch, date, validUntil, vetName: vet, clinicName: clinic },
        });
      }
      if (withOwner) {
        row(w.owner, owner, false, true);
        row(w.address, address, false, true);
        row(w.phone, phone, false, true);
        row(w.email, email, false, true);
      }
      const title =
        layout === 'booklet' ? w.booklet : layout === 'prescription' ? w.prescription : w.passport;
      const label =
        layout === 'booklet'
          ? 'booklet'
          : layout === 'prescription'
            ? 'rx'
            : layout.replace('_', '-');
      specs.push({
        file: `${language}-${label}-${pad(index + 1)}.${format}`,
        language,
        layout,
        format,
        tags,
        title: layout === 'passport_2' ? `${title} (2)` : title,
        rows,
        ...(stamp ? { stamp: clinic } : {}),
        ownerStrings,
        records,
      });
    }
  }
  return specs;
}
