// Pets core (CL-02 to CL-04, CL-08, CL-10) [US-020] [US-021] [US-022] [FR-048] [FR-051] [FR-053] [FR-057] [FR-058]
// [NFR-011] [NFR-034]: GET|POST /v1/pets, GET|PATCH /v1/pets/{petId}.
// Create is one transaction (003-B: META, IDENT, PASSPORT, COUNTERS) with a deterministic id from the Idempotency-Key.
// Every condition failure is read through `platform/ddb-errors.ts` (wire format). Never cached: ownership, config
// refusals (`withFreshLimit`), the owner's country. Logs carry ids only (CL-20).
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  IdempotencyKeySchema,
  ListPetsQuerySchema,
  PetCreateSchema,
  PetDetailSchema,
  PetIdParamsSchema,
  PetPageSchema,
  PetUpdateSchema,
  futureDateIssues,
  type PetCreate,
  type PetUpdate,
  type ListPetsQuery,
} from '@truffe-pet-health/shared/api/pets';
import { gsi1, GSI1_PREFIX, keys, pk } from '@truffe-pet-health/shared/model/keys';
import {
  PETS_LIMITS,
  PETS_RATE_SCOPES,
  PETS_FIELD_LIMITS,
} from '@truffe-pet-health/shared/pets/limits';
import { isIsoMicrochip } from '@truffe-pet-health/shared/pets/identification';
import { isFrenchCategoryApplicable } from '@truffe-pet-health/shared/pets/species';
import { decodeCursor, encodeCursor } from '../platform/cursor.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { cancellationReasons, conditionFailedItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  InvalidCursorError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { json, parseResponseBody } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { validationFailed, type ValidationIssue } from '../platform/middleware/validate.ts';
import { getAppLimits, withFreshLimit } from '../platform/app-config.ts';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import {
  etagHeaders,
  expectedVersion,
  isConditionFailed,
  isTransactionCanceled,
  readOwnerToday,
  transact,
} from './common.ts';
import { findDuplicates, normaliseOrIssue, getIdentificationItem } from './identification.ts';
import { contactExists } from '../contacts/repository.ts';
import { getPassportItem } from './passport.ts';
import {
  comparePets,
  getPetPhotoUrls,
  petIdOf,
  toDetail,
  toSummary,
  type DetailParts,
} from './view.ts';

type Item = Record<string, unknown>;

export const PET_CREATE_RATE_LIMIT: RateLimitOptions = {
  scope: PETS_RATE_SCOPES.createPerAccount,
  key: 'sub',
  ...PETS_LIMITS.createPerAccount,
};

const MAX_PAGES = 10;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** All items of a GSI1 `PET#<status>#` prefix of the owner (page loop bounded). */
const queryOwnerPets = async (sub: string, statusPrefix: string): Promise<Item[]> => {
  const items: Item[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)',
        ExpressionAttributeValues: { ':pk': pk.user(sub), ':prefix': statusPrefix },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) break;
  }
  return items;
};

const summaries = async (sub: string, pets: Item[]) => {
  const port = getPetPhotoUrls();
  return Promise.all(
    pets.map(async (meta) => toSummary(meta, await port.thumbUrl(sub, meta as PetMetaItem))),
  );
};

const activePetCount = async (sub: string): Promise<number> => {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userCounters(sub),
      ProjectionExpression: 'activePets',
    }),
  );
  const value: unknown = out.Item?.activePets;
  return typeof value === 'number' && value > 0 ? value : 0;
};

const listQuerySignature = (sub: string, view: string): string => `pets.list:${view}:${sub}`;

export const listPets = route<undefined, ListPetsQuery>(
  {
    schemas: { query: ListPetsQuerySchema },
  },
  async ({ auth, query, correlationId }) => {
    const sub = auth.sub;
    // Fresh read (CR-09): the list never reports a stale max after a deny or an operator change.
    const limits = await getAppLimits({ fresh: true });
    if (query.view === 'active') {
      const active = (await queryOwnerPets(sub, GSI1_PREFIX.activePet)).sort(comparePets);
      return json(
        200,
        parseResponseBody(PetPageSchema, {
          items: await summaries(sub, active),
          limits: { activePets: active.length, maxActivePets: limits.maxActivePets },
        }),
        { correlationId },
      );
    }

    // Archived (AP-07b): both statuses, all pages, sorted in memory, signed cursor without any name (CL-20).
    const [deceased, rehomed] = await Promise.all([
      queryOwnerPets(sub, 'PET#deceased#'),
      queryOwnerPets(sub, 'PET#rehomed#'),
    ]);
    const archived = [...deceased, ...rehomed].sort(comparePets);
    const pageSize = query.limit ?? PETS_FIELD_LIMITS.archivedPageDefault;
    const q = listQuerySignature(sub, 'archived');
    let start = 0;
    if (query.cursor !== undefined) {
      const k = await decodeCursor(query.cursor, { q, partitionKey: pk.user(sub) });
      const after = typeof k.after === 'string' ? k.after : undefined;
      const off = typeof k.off === 'number' && k.off >= 0 ? k.off : undefined;
      if (after === undefined || off === undefined) throw new InvalidCursorError();
      const index = archived.findIndex((meta) => petIdOf(meta) === after);
      start = index >= 0 ? index + 1 : Math.min(off, archived.length);
    }
    const page = archived.slice(start, start + pageSize);
    const last = page.at(-1);
    const nextCursor =
      last !== undefined && start + pageSize < archived.length
        ? await encodeCursor({
            q,
            k: { GSI1PK: pk.user(sub), after: petIdOf(last), off: start + pageSize },
          })
        : undefined;
    return json(
      200,
      parseResponseBody(PetPageSchema, {
        items: await summaries(sub, page),
        ...(nextCursor === undefined ? {} : { nextCursor }),
        limits: { activePets: await activePetCount(sub), maxActivePets: limits.maxActivePets },
      }),
      { correlationId },
    );
  },
);

/** 006: a `primaryVetContactId` whose contact is gone reads as none (one `GetItem`, only when the id is set). */
const isPrimaryVetDangling = async (sub: string, meta: Item): Promise<boolean> => {
  const id = meta.primaryVetContactId;
  return typeof id === 'string' && id !== '' && !(await contactExists(sub, id));
};

/** `PetDetail` of a known `META` (ident, passport and owner context read in parallel). */
export const loadPetDetail = async (
  sub: string,
  meta: Item,
  options: { consistent?: boolean } = {},
): Promise<ReturnType<typeof toDetail>> => {
  const consistent = options.consistent ?? false;
  const petId = petIdOf(meta);
  const [identification, passport, owner, photo, primaryVetDangling] = await Promise.all([
    getIdentificationItem(petId, consistent),
    getPassportItem(petId, consistent),
    readOwnerToday(sub, { consistent }),
    getPetPhotoUrls().photo(sub, meta as PetMetaItem),
    isPrimaryVetDangling(sub, meta),
  ]);
  return toDetail({
    meta,
    identification,
    passport,
    photo,
    homeCountry: owner.homeCountry,
    today: owner.today,
    primaryVetDangling,
  });
};

export const getPet = route<{ petId: string }>(
  { schemas: { path: PetIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    const sub = auth.sub;
    const [meta, identification, passport, owner] = await Promise.all([
      loadOwnedPet(sub, path.petId),
      getIdentificationItem(path.petId),
      getPassportItem(path.petId),
      readOwnerToday(sub, { consistent: false }),
    ]);
    const photo = await getPetPhotoUrls().photo(sub, meta);
    const detail = toDetail({
      meta,
      identification,
      passport,
      photo,
      homeCountry: owner.homeCountry,
      today: owner.today,
      primaryVetDangling: await isPrimaryVetDangling(sub, meta),
    });
    return json(200, parseResponseBody(PetDetailSchema, detail), {
      correlationId,
      headers: etagHeaders(Number(meta.version)),
    });
  },
);

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

const birthAttributes = (birthDate: PetCreate['birthDate']): Item => {
  if (birthDate === null || birthDate === undefined) return {};
  return 'date' in birthDate
    ? { birthDate: birthDate.date, birthDateApproximate: false }
    : { birthDate: birthDate.month, birthDateApproximate: true };
};

const textOrUndefined = (value: string | null | undefined): string | undefined =>
  value === null || value === undefined || value === '' ? undefined : value;

const idempotencyKeyOf = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const parsed = IdempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw validationFailed([
      {
        path: ['header', 'Idempotency-Key'],
        code: raw === undefined ? 'required' : 'invalid_format',
      },
    ]);
  }
  return parsed.data;
};

const createIssues = (
  body: PetCreate,
  owner: { today: string; homeCountry: string },
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  for (const i of futureDateIssues({ birthDate: body.birthDate }, owner.today)) {
    issues.push({ path: ['body', i.path], code: i.code });
  }
  for (const i of futureDateIssues({ date: body.identification?.date }, owner.today)) {
    issues.push({ path: ['body', 'identification', i.path], code: i.code });
  }
  for (const i of futureDateIssues({ issueDate: body.passport?.issueDate }, owner.today)) {
    issues.push({ path: ['body', 'passport', i.path], code: i.code });
  }
  if (
    body.frenchCategory !== null &&
    body.frenchCategory !== undefined &&
    !isFrenchCategoryApplicable(body.species, owner.homeCountry)
  ) {
    issues.push({ path: ['body', 'frenchCategory'], code: 'not_applicable' });
  }
  return issues;
};

export const postPet = route<undefined, undefined, PetCreate>(
  {
    schemas: { body: PetCreateSchema },
    rateLimit: [PET_CREATE_RATE_LIMIT],
  },
  async ({ auth, body, event, correlationId }) => {
    const sub = auth.sub;
    const key = idempotencyKeyOf(event.headers ?? {});
    const owner = await readOwnerToday(sub, { consistent: true });
    const issues = createIssues(body, owner);
    const normalised =
      body.identification === undefined
        ? undefined
        : normaliseOrIssue(body.identification.number, ['body', 'identification', 'number']);
    if (issues.length > 0) throw validationFailed(issues);

    const petId = idFromKey(sub, 'pet', key);
    const now = new Date().toISOString();
    const table = mainTableName();
    const category = body.frenchCategory ?? undefined;
    const meta: Item = {
      ...keys.pet(petId),
      ...gsi1.pet(sub, 'active', petId),
      entityType: 'Pet',
      ownerId: sub,
      status: 'active',
      name: body.name,
      species: body.species,
      ...(body.sex === null || body.sex === undefined ? {} : { sex: body.sex }),
      ...(body.neutered === null || body.neutered === undefined ? {} : { neutered: body.neutered }),
      ...birthAttributes(body.birthDate),
      ...(textOrUndefined(body.breed) === undefined ? {} : { breed: body.breed }),
      ...(textOrUndefined(body.colour) === undefined ? {} : { colour: body.colour }),
      ...(textOrUndefined(body.notes) === undefined ? {} : { notes: body.notes }),
      ...(category === undefined ? {} : { frenchCategory: category }),
      weightCount: 0,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    let identItem: Item | undefined;
    if (body.identification !== undefined && normalised !== undefined) {
      const i = body.identification;
      identItem = {
        ...keys.petIdentification(petId),
        ...gsi1.identificationNumber(sub, normalised, petId),
        entityType: 'PetIdentification',
        ownerId: sub,
        type: i.type,
        number: i.number,
        normalisedNumber: normalised,
        ...(textOrUndefined(i.date) === undefined ? {} : { date: i.date }),
        ...(textOrUndefined(i.location) === undefined ? {} : { location: i.location }),
        ...(i.type === 'tattoo' && typeof i.legible === 'boolean' ? { legible: i.legible } : {}),
        isoCompliant: i.type === 'microchip' && isIsoMicrochip(i.number),
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
    }
    let passportItem: Item | undefined;
    if (body.passport !== undefined) {
      const p = body.passport;
      const passportId = idFromKey(sub, 'passport', petId);
      passportItem = {
        ...keys.passport(petId, passportId),
        entityType: 'Passport',
        ownerId: sub,
        number: p.number,
        ...(textOrUndefined(p.issueDate) === undefined ? {} : { issueDate: p.issueDate }),
        ...(textOrUndefined(p.issuingVet) === undefined ? {} : { issuingVet: p.issuingVet }),
        ...(textOrUndefined(p.country) === undefined ? {} : { country: p.country }),
        ...(p.modelOverride === 'older-unknown' ? { modelOverride: p.modelOverride } : {}),
        current: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
    }

    const attempt = async (max: number): Promise<void> =>
      transact([
        {
          Put: {
            TableName: table,
            Item: meta,
            ConditionExpression: 'attribute_not_exists(PK)',
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        ...(identItem === undefined
          ? []
          : [
              {
                Put: {
                  TableName: table,
                  Item: identItem,
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
            ]),
        ...(passportItem === undefined
          ? []
          : [
              {
                Put: {
                  TableName: table,
                  Item: passportItem,
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
            ]),
        {
          Update: {
            TableName: table,
            Key: keys.userCounters(sub),
            UpdateExpression:
              'SET #et = if_not_exists(#et, :et) ADD activePets :one, petsTotal :one',
            ConditionExpression: 'attribute_not_exists(activePets) OR activePets < :max',
            ExpressionAttributeNames: { '#et': 'entityType' },
            ExpressionAttributeValues: { ':et': 'UserCounters', ':one': 1, ':max': max },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
      ]);

    const limits = await getAppLimits();
    let usedMax = limits.maxActivePets;
    for (let round = 0; ; round += 1) {
      try {
        await attempt(usedMax);
        break;
      } catch (err) {
        if (!isTransactionCanceled(err)) throw err;
        const reasons = cancellationReasons(err);
        const metaReason = reasons[0];
        const counters = reasons.at(-1);
        // META first (F-10): a replay by the same owner wins even when COUNTERS also failed.
        if (metaReason?.code === 'ConditionalCheckFailed') {
          const existing = metaReason.item;
          if (existing?.ownerId !== sub || existing.status === 'deleting')
            throw new NotFoundError();
          const detail = await loadPetDetail(sub, existing, { consistent: true });
          return json(200, parseResponseBody(PetDetailSchema, detail), {
            correlationId,
            headers: { ...etagHeaders(Number(existing.version)), 'idempotent-replay': 'true' },
          });
        }
        if (counters?.code === 'ConditionalCheckFailed') {
          const previous = usedMax;
          const decision = await withFreshLimit((l) => l.maxActivePets > previous);
          if (!decision.allowed || round >= 1) {
            throw new LimitReachedError({
              details: { limit: 'active_pets', max: decision.limits.maxActivePets },
            });
          }
          usedMax = decision.limits.maxActivePets;
          continue;
        }
        throw err;
      }
    }

    const duplicates =
      identItem === undefined || normalised === undefined
        ? []
        : await findDuplicates(sub, normalised, petId);
    const parts: DetailParts = {
      meta,
      identification: identItem,
      passport: passportItem,
      homeCountry: owner.homeCountry,
      today: owner.today,
      duplicates,
    };
    return json(201, parseResponseBody(PetDetailSchema, toDetail(parts)), {
      correlationId,
      headers: etagHeaders(1),
    });
  },
);

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

const TEXT_FIELDS = ['breed', 'colour', 'notes'] as const;
const PLAIN_FIELDS = ['name', 'species', 'sex', 'neutered'] as const;

export const patchPet = route<{ petId: string }, undefined, PetUpdate>(
  { schemas: { path: PetIdParamsSchema, body: PetUpdateSchema } },
  async ({ auth, path, body, event, correlationId }) => {
    const sub = auth.sub;
    const expected = expectedVersion(event.headers ?? {});
    const current = await loadOwnedPet(sub, path.petId, { requireActive: true });
    const owner = await readOwnerToday(sub, { consistent: true });

    const species = body.species ?? (current.species as PetCreate['species']);
    const issues: ValidationIssue[] = futureDateIssues(
      { birthDate: body.birthDate },
      owner.today,
    ).map((i) => ({ path: ['body', i.path], code: i.code }));
    const category = body.frenchCategory;
    if (
      category !== null &&
      category !== undefined &&
      !isFrenchCategoryApplicable(species, owner.homeCountry)
    ) {
      issues.push({ path: ['body', 'frenchCategory'], code: 'not_applicable' });
    }
    if (issues.length > 0) throw validationFailed(issues);

    const sets = ['#updated = :now', '#v = #v + :one'];
    const removes: string[] = [];
    const names: Record<string, string> = {
      '#updated': 'updatedAt',
      '#v': 'version',
      '#owner': 'ownerId',
      '#status': 'status',
    };
    const values: Record<string, unknown> = {
      ':now': new Date().toISOString(),
      ':one': 1,
      ':sub': sub,
      ':active': 'active',
      ':expected': expected,
    };
    const set = (field: string, value: unknown): void => {
      names[`#${field}`] = field;
      values[`:${field}`] = value;
      sets.push(`#${field} = :${field}`);
    };
    const remove = (field: string): void => {
      names[`#${field}`] = field;
      removes.push(`#${field}`);
    };
    for (const field of PLAIN_FIELDS) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === null) remove(field);
      else set(field, value);
    }
    for (const field of TEXT_FIELDS) {
      const value = body[field];
      if (value === undefined) continue;
      if (value === null || value === '') remove(field);
      else set(field, value);
    }
    if (body.birthDate !== undefined) {
      if (body.birthDate === null) {
        remove('birthDate');
        remove('birthDateApproximate');
      } else {
        const attrs = birthAttributes(body.birthDate);
        set('birthDate', attrs.birthDate);
        set('birthDateApproximate', attrs.birthDateApproximate);
      }
    }
    if (species !== 'dog' || category === null) remove('frenchCategory');
    else if (category !== undefined) set('frenchCategory', category);

    let updated: Item;
    try {
      const out = await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.pet(path.petId),
          UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${[...new Set(removes)].join(', ')}` : ''}`,
          ConditionExpression: '#owner = :sub AND #status = :active AND #v = :expected',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }),
      );
      updated = out.Attributes ?? {};
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
      const old = conditionFailedItem(err);
      if (old?.ownerId !== sub || old.status === 'deleting') throw new NotFoundError();
      if (old.status !== 'active') {
        throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
      }
      const currentDetail = await loadPetDetail(sub, old, { consistent: true });
      throw new ConflictError({ details: { current: currentDetail } });
    }
    const detail = await loadPetDetail(sub, updated, { consistent: true });
    return json(200, parseResponseBody(PetDetailSchema, detail), {
      correlationId,
      headers: etagHeaders(Number(updated.version)),
    });
  },
);
