// Rules version document of the rabies and travel rules engine (spec 009 CL-02, CL-18, CL-21) [FR-200] [FR-168]
// [FR-203] [NFR-023]. Every refinement sets `params.code` (a contract ValidationIssue code).
import { z } from 'zod';
import { COUNTRY_CODES } from '../reference/countries.ts';
import { countCodePoints, sanitiseFeedbackText } from '../feedback/limits.ts';
import { isValidLocalDate } from '../pets/dates.ts';
import { SPECIES } from '../pets/species.ts';
import { isValidZone } from '../time/zone.ts';
import {
  RULES_LIMITS,
  RULES_PACK_ID,
  RULES_PARAM_BOUNDS,
  RULES_VERSION_ID_PATTERN,
} from './limits.ts';

const L = RULES_LIMITS;

/** Rule codes the engine knows (CL-02). A version holds exactly these. */
export const RULE_CODES = [
  'RULE-ID-1',
  'RULE-RAB-1',
  'RULE-RAB-2',
  'RULE-RAB-3',
  'RULE-RAB-4',
  'RULE-RAB-5',
  'RULE-TRV-1',
  'RULE-TRV-2',
  'RULE-PSP-1',
  'RULE-ECH-1',
  'RULE-NB-1',
  'RULE-YNG-1',
] as const;
export type RuleCode = (typeof RULE_CODES)[number];
export const RuleCodeSchema = z.enum(RULE_CODES);

export const RulesVersionIdSchema = z.string().regex(RULES_VERSION_ID_PATTERN);

/** Extra territory code accepted next to `COUNTRY_CODES` (Northern Ireland). */
export const NORTHERN_IRELAND_CODE = 'GB-NIR';

export function isCountryOrTerritory(value: string): boolean {
  return value === NORTHERN_IRELAND_CODE || (COUNTRY_CODES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Ctx = z.RefinementCtx;

function fail(
  ctx: Ctx,
  code: string,
  extra: Record<string, unknown> = {},
  path?: PropertyKey[],
): void {
  ctx.addIssue({
    code: 'custom',
    message: code,
    ...(path ? { path } : {}),
    params: { code, ...extra },
  });
}

/** Calendar date inside the content window (CL-18): `invalid_date`, then `out_of_range`. */
export const RulesDateSchema = z.string().superRefine((v, ctx) => {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) || !isValidLocalDate(v)) {
    fail(ctx, 'invalid_date');
  } else if (v < L.contentDateMin || v > L.contentDateMax) {
    fail(ctx, 'out_of_range', { min: L.contentDateMin, max: L.contentDateMax });
  }
});

function boundedInt(min: number, max: number): z.ZodType<number> {
  return z.number().superRefine((v, ctx) => {
    if (!Number.isInteger(v) || v < min || v > max) fail(ctx, 'out_of_bounds', { min, max });
  });
}

export const CountryOrTerritorySchema = z.string().superRefine((v, ctx) => {
  if (!isCountryOrTerritory(v)) fail(ctx, 'unknown_country');
});

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

const NBSP = '\u00A0';
const SPACES = '[ \\t\\u00A0\\u202F]*';

/**
 * Project French typography (NFR-023): U+00A0 inside « », and before `:` `;` `!` `?` when the sign ends a word
 * (followed by a space or the end). Times (12:30), URLs and `?!` runs are left alone. Idempotent.
 */
export function normaliseFrenchTypography(text: string): string {
  return text
    .replace(new RegExp(`«${SPACES}`, 'g'), `«${NBSP}`)
    .replace(new RegExp(`${SPACES}»`, 'g'), `${NBSP}»`)
    .replace(
      new RegExp(`(?<=[^\\s:;!?«\\u00A0\\u202F])${SPACES}([:;!?])(?=\\s|$)`, 'g'),
      `${NBSP}$1`,
    );
}

/** Plain text of one language: control and format characters removed, no `<` `>`, 1-2,000 code points. */
function plainText(value: string, ctx: Ctx, path: PropertyKey[]): string {
  const clean = sanitiseFeedbackText(value);
  if (/[<>]/.test(clean)) fail(ctx, 'invalid_characters', {}, path);
  const n = countCodePoints(clean);
  if (n < L.textMin) fail(ctx, 'missing_translation', {}, path);
  else if (n > L.textMax) fail(ctx, 'too_big', { maximum: L.textMax }, path);
  return clean;
}

/** `{ fr, en }`, both required (`missing_translation`), French typography applied to `fr`. */
export const LocalisedSchema = z
  .strictObject({ fr: z.string().optional(), en: z.string().optional() })
  .transform((v, ctx) => {
    const out = { fr: '', en: '' };
    for (const lang of ['fr', 'en'] as const) {
      const raw = v[lang];
      if (raw === undefined) {
        fail(ctx, 'missing_translation', {}, [lang]);
      } else {
        const t = plainText(raw, ctx, [lang]);
        out[lang] = lang === 'fr' ? normaliseFrenchTypography(t) : t;
      }
    }
    return out;
  });
export interface Localised {
  fr: string;
  en: string;
}

export const HttpsUrlSchema = z.string().superRefine((v, ctx) => {
  let ok = v.length <= L.linkUrlMax;
  if (ok) {
    try {
      const u = new URL(v);
      ok = u.protocol === 'https:' && u.username === '' && u.password === '' && u.hostname !== '';
    } catch {
      ok = false;
    }
  }
  if (!ok) fail(ctx, 'invalid_link');
});

export const LinkSchema = z.strictObject({ label: LocalisedSchema, url: HttpsUrlSchema });
export interface Link {
  label: Localised;
  url: string;
}

/**
 * Where a verification comes from (staff text, 3 to 200 code points): the same sanitising as every other staff text
 * (control, bidi and zero-width characters removed, lone surrogates replaced, trimmed), then the length in code points.
 */
export const SourceSchema = z
  .string()
  .transform(sanitiseFeedbackText)
  .pipe(
    z.string().superRefine((v, ctx) => {
      const n = countCodePoints(v);
      if (n < L.sourceMin) fail(ctx, 'too_small', { minimum: L.sourceMin });
      else if (n > L.sourceMax) fail(ctx, 'too_big', { maximum: L.sourceMax });
    }),
  );

export const LastVerifiedSchema = z.strictObject({
  date: RulesDateSchema,
  source: SourceSchema,
  /** Set by the server (staff sub); ignored on input. */
  by: z.string().max(100).optional(),
  /** Set by the server; back office only. */
  byName: z.string().max(200).optional(),
});
export type LastVerified = z.infer<typeof LastVerifiedSchema>;

// ---------------------------------------------------------------------------
// Rule parameters (CL-02, bounds CL-18)
// ---------------------------------------------------------------------------

const SpeciesListSchema = z.array(z.enum(SPECIES)).min(1).max(SPECIES.length);
const B = RULES_PARAM_BOUNDS;

export const RuleParamsSchemas = {
  'RULE-ID-1': z.strictObject({
    tattooCutoffDate: RulesDateSchema,
    transponderTransitionDate: RulesDateSchema,
  }),
  'RULE-RAB-1': z.strictObject({}),
  'RULE-RAB-2': z.strictObject({ minAgeDays: boundedInt(B.minAgeDays.min, B.minAgeDays.max) }),
  'RULE-RAB-3': z.strictObject({ waitingDays: boundedInt(B.waitingDays.min, B.waitingDays.max) }),
  'RULE-RAB-4': z.strictObject({}),
  'RULE-RAB-5': z.strictObject({}),
  'RULE-TRV-1': z.strictObject({ species: SpeciesListSchema }),
  'RULE-TRV-2': z.strictObject({}),
  'RULE-PSP-1': z
    .strictObject({ transitionDate: RulesDateSchema, legacyAcceptedUntil: RulesDateSchema })
    .superRefine((v, ctx) => {
      if (
        isValidLocalDate(v.transitionDate) &&
        isValidLocalDate(v.legacyAcceptedUntil) &&
        v.transitionDate >= v.legacyAcceptedUntil
      ) {
        fail(ctx, 'date_order', {}, ['legacyAcceptedUntil']);
      }
    }),
  'RULE-ECH-1': z
    .strictObject({
      territories: z.array(CountryOrTerritorySchema).min(1).max(100),
      minHours: boundedInt(B.hours.min, B.hours.max),
      maxHours: boundedInt(B.hours.min, B.hours.max),
      species: SpeciesListSchema,
    })
    .superRefine((v, ctx) => {
      if (v.maxHours >= B.hours.min && v.maxHours <= B.hours.max && v.maxHours < v.minHours) {
        fail(ctx, 'out_of_bounds', { min: v.minHours, max: B.hours.max }, ['maxHours']);
      }
    }),
  'RULE-NB-1': z.strictObject({ maxAnimals: boundedInt(B.maxAnimals.min, B.maxAnimals.max) }),
  'RULE-YNG-1': z.strictObject({}),
} as const satisfies Record<RuleCode, z.ZodType>;

export interface RuleParamsByCode {
  'RULE-ID-1': { tattooCutoffDate: string; transponderTransitionDate: string };
  'RULE-RAB-1': Record<string, never>;
  'RULE-RAB-2': { minAgeDays: number };
  'RULE-RAB-3': { waitingDays: number };
  'RULE-RAB-4': Record<string, never>;
  'RULE-RAB-5': Record<string, never>;
  'RULE-TRV-1': { species: (typeof SPECIES)[number][] };
  'RULE-TRV-2': Record<string, never>;
  'RULE-PSP-1': { transitionDate: string; legacyAcceptedUntil: string };
  'RULE-ECH-1': {
    territories: string[];
    minHours: number;
    maxHours: number;
    species: (typeof SPECIES)[number][];
  };
  'RULE-NB-1': { maxAnimals: number };
  'RULE-YNG-1': Record<string, never>;
}

// ---------------------------------------------------------------------------
// Rule content and document
// ---------------------------------------------------------------------------

const LegalBasisEntrySchema = z.strictObject({
  citation: LocalisedSchema,
  celex: z.string().regex(L.celexPattern).optional(),
});

/** One rule, without its `params` shape (validated per code by `RulesMapSchema`). */
const RuleBodySchema = z.strictObject({
  params: z.record(z.string(), z.unknown()),
  title: LocalisedSchema,
  text: LocalisedSchema,
  legalBasis: z.array(LegalBasisEntrySchema).min(1).max(L.legalBasisMax),
  links: z.array(LinkSchema).max(L.linksMax),
  lastVerified: LastVerifiedSchema.optional(),
});

export interface RuleContent<P = Record<string, unknown>> {
  params: P;
  title: Localised;
  text: Localised;
  legalBasis: { citation: Localised; celex?: string | undefined }[];
  links: Link[];
  lastVerified?: LastVerified | undefined;
}
export type RulesMap = { [C in RuleCode]: RuleContent<RuleParamsByCode[C]> };

/** Exactly the engine's rule codes (`unknown_rule`, `missing_rule`), each with its own `params` schema. */
export const RulesMapSchema = z.record(z.string(), z.unknown()).transform((raw, ctx) => {
  const known = RULE_CODES as readonly string[];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) fail(ctx, 'unknown_rule', {}, [key]);
  }
  const out: Record<string, unknown> = {};
  for (const code of RULE_CODES) {
    if (!(code in raw)) {
      fail(ctx, 'missing_rule', {}, [code]);
      continue;
    }
    const body = RuleBodySchema.safeParse(raw[code]);
    const params = RuleParamsSchemas[code].safeParse(
      typeof raw[code] === 'object' && raw[code] !== null
        ? (raw[code] as { params?: unknown }).params
        : undefined,
    );
    if (!body.success) {
      for (const i of body.error.issues) {
        if (i.path[0] === 'params' && !params.success) continue; // reported by the per-code schema
        ctx.issues.push({ ...i, path: [code, ...i.path] } as z.core.$ZodRawIssue);
      }
    }
    if (!params.success) {
      for (const i of params.error.issues) {
        ctx.issues.push({ ...i, path: [code, 'params', ...i.path] } as z.core.$ZodRawIssue);
      }
    }
    if (body.success && params.success) out[code] = { ...body.data, params: params.data };
  }
  return out as unknown as RulesMap;
});

export const NationalNoteSchema = z.strictObject({
  noteId: z.string().regex(L.notePattern),
  destination: CountryOrTerritorySchema,
  text: LocalisedSchema,
  legalBasis: LocalisedSchema,
  link: LinkSchema.optional(),
});

export const RulesVersionContentSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    packId: z.literal(RULES_PACK_ID),
    engineMajor: z.number().int().min(1),
    effectiveFrom: RulesDateSchema,
    coverage: z.strictObject({
      origins: z.array(CountryOrTerritorySchema).min(1).max(300),
      destinations: z.array(CountryOrTerritorySchema).min(1).max(300),
      notCoveredLink: LinkSchema,
    }),
    countryZones: z.record(z.string(), z.string().max(L.zoneMax)).superRefine((zones, ctx) => {
      const keys = Object.keys(zones);
      if (keys.length > L.countryZonesMax) fail(ctx, 'too_big', { maximum: L.countryZonesMax });
      for (const key of keys) {
        if (!isCountryOrTerritory(key)) fail(ctx, 'unknown_country', {}, [key]);
      }
    }),
    rules: RulesMapSchema,
    nationalNotes: z.array(NationalNoteSchema).max(L.nationalNotesMax),
  })
  .superRefine((v, ctx) => {
    for (const dest of v.coverage.destinations) {
      const zone = v.countryZones[dest];
      if (zone === undefined) fail(ctx, 'missing_zone', {}, ['countryZones', dest]);
    }
    for (const [code, zone] of Object.entries(v.countryZones)) {
      if (!isValidZone(zone)) fail(ctx, 'invalid_zone', {}, ['countryZones', code]);
    }
  });
export type RulesVersionContent = z.infer<typeof RulesVersionContentSchema>;

// ---------------------------------------------------------------------------
// Canonical JSON (checksum input, data-model 2.2)
// ---------------------------------------------------------------------------

/** JSON with object keys sorted at every level and no whitespace; `undefined` members are dropped. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const parts = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
