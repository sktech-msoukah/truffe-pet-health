// Confirm steps on pets (007 CL-15, CL-23; data-model 007 section 4.1 step 11.3) [FR-142] [FR-143] [FR-214]: the new pet of a
// group (003 transaction shape: META + identification + counters, deterministic id `imp-<importId>-<groupId>`), the
// identification of an existing pet filled from the document (existing values are kept unless "use the document value";
// a confirmed correction replaces the number) and the passport. Every write is idempotent: a second confirm or a resume
// converges. Values never reach a log.
import { GetCommand, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { gsi1, keys } from '@truffe-pet-health/shared/model/keys';
import { isIsoMicrochip } from '@truffe-pet-health/shared/pets/identification';
import { getIdentificationItem } from '../../pets/identification.ts';
import { getPassportItem } from '../../pets/passport.ts';
import { cancellationReasons, type PlainItem } from '../../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { getAppLimits } from '../../platform/app-config.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { LimitReachedError, NotFoundError } from '../../platform/errors.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import { isConditionFailed, isTransactionCanceled, transact } from '../../pets/common.ts';
import { passportValuesOf, petValuesOf } from '../proposal-body.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Id of the pet created for an import group (deterministic: two confirms create one pet). */
export const importPetId = (sub: string, importId: string, groupId: string): string =>
  idFromKey(sub, 'pet', `imp-${importId}-${groupId}`);

/** 409 `LIMIT_REACHED active_pets` before anything is written when the new pets would exceed the limit. */
export async function assertPetCapacity(sub: string, newPets: number): Promise<void> {
  if (newPets === 0) return;
  const [limits, counters] = await Promise.all([
    getAppLimits({ fresh: true }),
    getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.userCounters(sub),
        ProjectionExpression: '#active',
        ExpressionAttributeNames: { '#active': 'activePets' },
        ConsistentRead: true,
      }),
    ),
  ]);
  const active = typeof counters.Item?.activePets === 'number' ? counters.Item.activePets : 0;
  if (active + newPets > limits.maxActivePets) {
    throw new LimitReachedError({ details: { limit: 'active_pets', max: limits.maxActivePets } });
  }
}

// ---------------------------------------------------------------------------
// New pet
// ---------------------------------------------------------------------------

/** Creates the pet of a `new_pet` group from its accepted identification proposal; returns its id (a replay too). */
export async function createPetFromProposal(input: {
  sub: string;
  importId: string;
  groupId: string;
  proposal: PlainItem;
  now: Date;
}): Promise<string> {
  const { sub } = input;
  const petId = importPetId(sub, input.importId, input.groupId);
  const values = petValuesOf(input.proposal);
  if (values.name === undefined || values.species === undefined) throw new NotFoundError();
  const now = input.now.toISOString();
  const meta: PlainItem = {
    ...keys.pet(petId),
    ...gsi1.pet(sub, 'active', petId),
    entityType: 'Pet',
    ownerId: sub,
    status: 'active',
    name: values.name,
    species: values.species,
    ...(values.sex === undefined ? {} : { sex: values.sex }),
    ...(values.breed === undefined ? {} : { breed: values.breed }),
    ...(values.colour === undefined ? {} : { colour: values.colour }),
    ...(values.birthDate === undefined
      ? {}
      : { birthDate: values.birthDate, birthDateApproximate: false }),
    weightCount: 0,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
  const ident = values.identification;
  const normalised = values.normalisedNumber;
  const identItem: PlainItem | undefined =
    ident === undefined || normalised === undefined
      ? undefined
      : {
          ...keys.petIdentification(petId),
          ...gsi1.identificationNumber(sub, normalised, petId),
          entityType: 'PetIdentification',
          ownerId: sub,
          type: ident.type,
          number: ident.number,
          normalisedNumber: normalised,
          ...(str(ident.date) === undefined ? {} : { date: ident.date }),
          ...(str(ident.location) === undefined ? {} : { location: ident.location }),
          isoCompliant: ident.type === 'microchip' && isIsoMicrochip(ident.number),
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
  const table = mainTableName();
  const limits = await getAppLimits({ fresh: true });
  try {
    await transact([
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
      {
        Update: {
          TableName: table,
          Key: keys.userCounters(sub),
          UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #active :one, #total :one',
          ConditionExpression: 'attribute_not_exists(#active) OR #active < :max',
          ExpressionAttributeNames: {
            '#et': 'entityType',
            '#active': 'activePets',
            '#total': 'petsTotal',
          },
          ExpressionAttributeValues: {
            ':et': 'UserCounters',
            ':one': 1,
            ':max': limits.maxActivePets,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    const first = reasons[0];
    if (first?.code === 'ConditionalCheckFailed') {
      // A replay (same key): the pet of this group already exists for this owner.
      if (first.item?.ownerId === sub && first.item.status !== 'deleting') return petId;
      throw new NotFoundError();
    }
    if (reasons.at(-1)?.code === 'ConditionalCheckFailed') {
      throw new LimitReachedError({ details: { limit: 'active_pets', max: limits.maxActivePets } });
    }
    throw err;
  }
  return petId;
}

// ---------------------------------------------------------------------------
// Existing pet: identification and profile
// ---------------------------------------------------------------------------

/** Profile fields the document may fill: attribute, the proposal field that carries it, and "is it empty". */
const PROFILE_FIELDS: readonly {
  attribute: 'name' | 'species' | 'sex' | 'breed' | 'colour' | 'birthDate';
  field: string;
  empty: (v: unknown) => boolean;
}[] = [
  { attribute: 'name', field: 'name', empty: (v) => str(v) === undefined },
  { attribute: 'species', field: 'species', empty: (v) => str(v) === undefined },
  { attribute: 'sex', field: 'sex', empty: (v) => str(v) === undefined || v === 'unknown' },
  { attribute: 'breed', field: 'breed', empty: (v) => str(v) === undefined },
  { attribute: 'colour', field: 'colour', empty: (v) => str(v) === undefined },
  { attribute: 'birthDate', field: 'dateOfBirth', empty: (v) => str(v) === undefined },
];

/**
 * Fills the pet's profile and identification from an accepted identification proposal (CL-15). Existing values are kept
 * unless the owner picked "use the document value" for the field; `correction` (a confirmed chip mismatch) replaces the
 * identification number. A pet that is not active is read-only (409), a missing one 404 (both from `loadOwnedPet`).
 */
export async function applyIdentification(input: {
  sub: string;
  petId: string;
  proposal: PlainItem;
  correction: boolean;
  now: Date;
}): Promise<void> {
  const { sub, petId, proposal } = input;
  const values = petValuesOf(proposal);
  const useDocument = new Set(
    Array.isArray(proposal.useDocumentValue)
      ? (proposal.useDocumentValue as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
  );
  const now = input.now.toISOString();

  // Profile (META), one retry on a version race.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const pet = await loadOwnedPet(sub, petId, { requireActive: true, consistent: true });
    const set: Record<string, unknown> = {};
    for (const f of PROFILE_FIELDS) {
      const value = values[f.attribute];
      if (value === undefined) continue;
      if (f.empty(pet[f.attribute]) || (useDocument.has(f.field) && pet[f.attribute] !== value)) {
        set[f.attribute] = value;
        if (f.attribute === 'birthDate') set.birthDateApproximate = false;
      }
    }
    if (Object.keys(set).length === 0) break;
    const names: Record<string, string> = {
      '#owner': 'ownerId',
      '#v': 'version',
      '#updated': 'updatedAt',
    };
    const vals: Record<string, unknown> = {
      ':sub': sub,
      ':v': pet.version,
      ':one': 1,
      ':now': now,
    };
    const parts = ['#updated = :now'];
    Object.entries(set).forEach(([attr, value], i) => {
      names[`#a${i}`] = attr;
      vals[`:a${i}`] = value;
      parts.push(`#a${i} = :a${i}`);
    });
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.pet(petId),
          UpdateExpression: `SET ${parts.join(', ')} ADD #v :one`,
          ConditionExpression: '#owner = :sub AND #v = :v',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: vals,
        }),
      );
      break;
    } catch (err) {
      if (!isConditionFailed(err) || attempt === 1) throw err;
    }
  }

  // Identification (IDENT).
  const ident = values.identification;
  const normalised = values.normalisedNumber;
  if (ident === undefined || normalised === undefined) return;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stored = await getIdentificationItem(petId, true);
    if (stored === undefined) {
      try {
        await getDocClient().send(
          new PutCommand({
            TableName: mainTableName(),
            Item: {
              ...keys.petIdentification(petId),
              ...gsi1.identificationNumber(sub, normalised, petId),
              entityType: 'PetIdentification',
              ownerId: sub,
              type: ident.type,
              number: ident.number,
              normalisedNumber: normalised,
              ...(str(ident.date) === undefined ? {} : { date: ident.date }),
              ...(str(ident.location) === undefined ? {} : { location: ident.location }),
              isoCompliant: ident.type === 'microchip' && isIsoMicrochip(ident.number),
              createdAt: now,
              updatedAt: now,
              version: 1,
            },
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
        return;
      } catch (err) {
        if (!isConditionFailed(err) || attempt === 1) throw err;
        continue;
      }
    }
    const sameNumber = stored.normalisedNumber === normalised;
    if (!sameNumber && !input.correction) return;
    const set: Record<string, unknown> = {};
    if (!sameNumber) {
      set.type = ident.type;
      set.number = ident.number;
      set.normalisedNumber = normalised;
      set.isoCompliant = ident.type === 'microchip' && isIsoMicrochip(ident.number);
      Object.assign(set, gsi1.identificationNumber(sub, normalised, petId));
    }
    if (
      str(ident.date) !== undefined &&
      (str(stored.date) === undefined || useDocument.has('implantationDate'))
    ) {
      set.date = ident.date;
    }
    if (
      str(ident.location) !== undefined &&
      (str(stored.location) === undefined || useDocument.has('implantationLocation'))
    ) {
      set.location = ident.location;
    }
    if (Object.keys(set).length === 0) return;
    const names: Record<string, string> = { '#v': 'version', '#updated': 'updatedAt' };
    const vals: Record<string, unknown> = { ':v': stored.version, ':one': 1, ':now': now };
    const parts = ['#updated = :now'];
    Object.entries(set).forEach(([attr, value], i) => {
      names[`#a${i}`] = attr;
      vals[`:a${i}`] = value;
      parts.push(`#a${i} = :a${i}`);
    });
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.petIdentification(petId),
          UpdateExpression: `SET ${parts.join(', ')} ADD #v :one`,
          ConditionExpression: 'attribute_exists(PK) AND #v = :v',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: vals,
        }),
      );
      return;
    } catch (err) {
      if (!isConditionFailed(err) || attempt === 1) throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Passport
// ---------------------------------------------------------------------------

/** Creates the pet's passport, or fills its empty fields (an existing number is never replaced). */
export async function applyPassport(input: {
  sub: string;
  petId: string;
  proposal: PlainItem;
  now: Date;
}): Promise<void> {
  const { sub, petId } = input;
  const values = passportValuesOf(input.proposal);
  if (values.number === undefined) return;
  const now = input.now.toISOString();
  await loadOwnedPet(sub, petId, { requireActive: true, consistent: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stored = await getPassportItem(petId, true);
    if (stored === undefined) {
      const passportId = idFromKey(sub, 'passport', petId);
      try {
        await getDocClient().send(
          new PutCommand({
            TableName: mainTableName(),
            Item: {
              ...keys.passport(petId, passportId),
              entityType: 'Passport',
              ownerId: sub,
              number: values.number,
              ...(values.issueDate === undefined ? {} : { issueDate: values.issueDate }),
              ...(values.issuingVet === undefined ? {} : { issuingVet: values.issuingVet }),
              ...(values.country === undefined ? {} : { country: values.country }),
              current: true,
              createdAt: now,
              updatedAt: now,
              version: 1,
            },
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
        return;
      } catch (err) {
        if (!isConditionFailed(err) || attempt === 1) throw err;
        continue;
      }
    }
    const set: Record<string, unknown> = {};
    for (const name of ['issueDate', 'issuingVet', 'country'] as const) {
      if (values[name] !== undefined && str(stored[name]) === undefined) set[name] = values[name];
    }
    if (Object.keys(set).length === 0) return;
    const names: Record<string, string> = { '#v': 'version', '#updated': 'updatedAt' };
    const vals: Record<string, unknown> = { ':v': stored.version, ':one': 1, ':now': now };
    const parts = ['#updated = :now'];
    Object.entries(set).forEach(([attr, value], i) => {
      names[`#a${i}`] = attr;
      vals[`:a${i}`] = value;
      parts.push(`#a${i} = :a${i}`);
    });
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: { PK: stored.PK, SK: stored.SK },
          UpdateExpression: `SET ${parts.join(', ')} ADD #v :one`,
          ConditionExpression: 'attribute_exists(PK) AND #v = :v',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: vals,
        }),
      );
      return;
    } catch (err) {
      if (!isConditionFailed(err) || attempt === 1) throw err;
    }
  }
}
