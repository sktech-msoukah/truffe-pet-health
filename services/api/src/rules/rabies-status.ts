// Rabies status of a pet, computed on read (009 D2, D3; CL-04, CL-10, CL-11, CL-14) [FR-152] [FR-154] [FR-157] [FR-169]
// [NFR-004]. Nothing is stored (data-model 009 invariant 8): every call reads the facts (SC), the catalogue (EC, 10 s
// cache) and evaluates with the engine. Fail safe: a version whose content cannot be trusted gives `unknown` with
// `missing: ['rules_unavailable']`, never a guess.
import {
  evaluateRabies,
  type EngineVersion,
  type IdentificationFact,
  type RabiesClassificationContext,
  type RabiesEvaluation,
  type RabiesFacts,
  type VaccinationFact,
} from '@truffe-pet-health/rules-engine';
import type { RabiesSlot } from '@truffe-pet-health/shared/api/records';
import type { RabiesStatus } from '@truffe-pet-health/shared/api/rules';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { todayInZone } from '@truffe-pet-health/shared/time/zone';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import { logger } from '../platform/logger.ts';
import { RulesContentInvalid, readCatalog, resolveEngineVersion, type Catalog } from './catalog.ts';
import { batchGetIdentifications, loadRabiesFacts, type PetFactsMeta } from './rabies-facts.ts';
import { toRabiesSlot, toRabiesStatus, unknownSlot, type RulesLang } from './view.ts';

/** The rules reason in the product zone (staleness, version selection): FR-042 "today in Europe/Paris". */
export const RULES_TIME_ZONE = 'Europe/Paris';
/** Dashboard evaluation concurrency (plan D3, AP-62). */
export const SLOTS_CONCURRENCY = 5;

/** The caller: `sub` for the ownership check, `timeZone` for the default date (from `readOwnerContext`). */
export interface RulesOwner {
  sub: string;
  timeZone: string;
}

export interface RabiesOptions {
  /** Language of the legal-basis citations and link labels; default `fr`. */
  lang?: RulesLang;
  /** Injected clock (`computedAt`, the Europe/Paris today of the staleness checks). */
  now?: () => Date;
}

export interface StatusOptions extends RabiesOptions {
  /** An owner-checked `META` the caller already holds (skips the `loadOwnedPet` read). */
  pet?: PetMetaItem;
}

/** The engine result and the content it used (for the view's legal basis); `content` is null without a version. */
export interface FactsEvaluation {
  evaluation: RabiesEvaluation;
  content: RulesVersionContent | null;
  version: EngineVersion | null;
}

const clock = (o: RabiesOptions): Date => (o.now ?? (() => new Date()))();

/**
 * The engine version for `date`, or null when nothing is published or its content is invalid (fail safe, logged by
 * the loader). Any other error (DynamoDB) propagates.
 */
async function versionOrNull(
  catalog: Catalog,
  date: string,
  today: string,
): Promise<EngineVersion | null> {
  try {
    return await resolveEngineVersion(catalog, date, today);
  } catch (err) {
    if (err instanceof RulesContentInvalid) return null;
    throw err;
  }
}

/** Evaluates `facts` on `date` against the catalogue (read through the cache). Shared by the routes and the slots. */
export async function evaluateFacts(
  facts: RabiesFacts,
  date: string,
  options: RabiesOptions = {},
  catalog?: Catalog,
): Promise<FactsEvaluation> {
  const today = todayInZone(RULES_TIME_ZONE, clock(options));
  const cat = catalog ?? (await readCatalog());
  const version = await versionOrNull(cat, date, today);
  return {
    evaluation: evaluateRabies(facts, version, { date, today }),
    content: version?.content ?? null,
    version,
  };
}

/**
 * `GET /v1/pets/{petId}/rabies-status` (AP-61). `loadOwnedPet` (SC) raises `NotFoundError` for another owner's pet
 * (CL-10); `date` defaults to today in the owner's zone. Returns the wire `RabiesStatus`.
 */
export async function computeRabiesStatus(
  owner: RulesOwner,
  petId: string,
  date?: string,
  options: StatusOptions = {},
): Promise<RabiesStatus> {
  const pet = options.pet ?? (await loadOwnedPet(owner.sub, petId));
  const now = clock(options);
  const on = date ?? todayInZone(owner.timeZone, now);
  const [facts, catalog] = await Promise.all([loadRabiesFacts(petId, pet), readCatalog()]);
  const { evaluation, content } = await evaluateFacts(facts, on, options, catalog);
  return toRabiesStatus(petId, evaluation, content, options.lang ?? 'fr', now.toISOString());
}

/** What the 005 record view needs to classify a rabies record with the engine chain (CL-07). */
export interface RecordClassificationInputs {
  /** The rabies vaccinations of the pet (the record itself included). */
  history: readonly VaccinationFact[];
  /** The facts and parameters of RULE-RAB-1/2/3; null when the rules are unavailable (the view says `unknown`). */
  context: RabiesClassificationContext | null;
}

/**
 * The facts (META, IDENT, rabies vaccinations: SC) and the rules in force on `today` for the record view. A catalogue
 * or content that cannot be used gives `context: null`, never a guess (CL-11); the failure is logged by the loader.
 */
export async function loadRecordClassificationInputs(
  sub: string,
  petId: string,
  today: string,
  options: StatusOptions = {},
): Promise<RecordClassificationInputs> {
  let facts: RabiesFacts;
  try {
    const pet = options.pet ?? (await loadOwnedPet(sub, petId));
    facts = await loadRabiesFacts(petId, pet);
  } catch (err) {
    // Fail safe (R2-01): a facts read that fails must not turn a record read or write into a 5xx.
    logger.error('RabiesEvaluationFailed', {
      scope: 'record_classification',
      error: errorName(err),
    });
    return { history: [], context: null };
  }
  let version: EngineVersion | null = null;
  try {
    const catalog = await readCatalog();
    version = await versionOrNull(catalog, today, todayInZone(RULES_TIME_ZONE, clock(options)));
  } catch (err) {
    logger.error('RabiesEvaluationFailed', {
      scope: 'record_classification',
      error: errorName(err),
    });
  }
  if (version === null) return { history: facts.vaccinations, context: null };
  return {
    history: facts.vaccinations,
    context: {
      identification: facts.identification,
      birthDate: facts.birthDate,
      minAgeDays: version.content.rules['RULE-RAB-2'].params.minAgeDays,
      waitingDays: version.content.rules['RULE-RAB-3'].params.waitingDays,
    },
  };
}

/** A pet of the dashboard: its id and the `META` attributes of the (EC) GSI1 pets list. */
export interface SlotPet extends PetFactsMeta {
  petId: string;
}

async function pool<T, R>(
  items: readonly T[],
  size: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

/**
 * Slots of the dashboard (AP-62): one catalogue read and one content load, one `BatchGetItem` of the `IDENT` items,
 * then one LSI2 query per pet (concurrency 5). A pet that fails gets `{ status: 'unknown' }` and a
 * `RabiesEvaluationFailed` log; the others are computed. Rules unavailable gives `unknown` + `rules_unavailable` for all.
 * `today` is the owner's local date (the evaluated date). The result is keyed by `petId`.
 */
export async function computeRabiesSlots(
  owner: RulesOwner,
  pets: readonly SlotPet[],
  today: string,
  options: RabiesOptions = {},
): Promise<Map<string, RabiesSlot>> {
  const slots = new Map<string, RabiesSlot>();
  if (pets.length === 0) return slots;

  let catalog: Catalog | undefined;
  try {
    catalog = await readCatalog();
  } catch (err) {
    logger.error('RabiesEvaluationFailed', { scope: 'catalog', error: errorName(err) });
  }
  const rulesToday = todayInZone(RULES_TIME_ZONE, clock(options));
  let version: EngineVersion | null = null;
  if (catalog !== undefined) {
    try {
      version = await versionOrNull(catalog, today, rulesToday);
    } catch (err) {
      logger.error('RabiesEvaluationFailed', { scope: 'version', error: errorName(err) });
    }
  }

  let idents: Map<string, IdentificationFact | null> | undefined;
  try {
    idents = await batchGetIdentifications(pets.map((p) => p.petId));
  } catch (err) {
    logger.error('RabiesEvaluationFailed', { scope: 'identifications', error: errorName(err) });
  }

  const results = await pool(pets, SLOTS_CONCURRENCY, async (pet): Promise<RabiesSlot> => {
    try {
      if (idents === undefined) throw new Error('identifications unavailable');
      const facts = await loadRabiesFacts(pet.petId, pet, idents.get(pet.petId) ?? null);
      return toRabiesSlot(evaluateRabies(facts, version, { date: today, today: rulesToday }));
    } catch (err) {
      logger.error('RabiesEvaluationFailed', { petId: pet.petId, error: errorName(err) });
      return unknownSlot();
    }
  });
  pets.forEach((pet, i) => slots.set(pet.petId, results[i] ?? unknownSlot()));
  void owner; // reserved: the slots are computed for the caller's pets only (the caller lists them by owner)
  return slots;
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');
