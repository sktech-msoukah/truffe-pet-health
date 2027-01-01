// Vet contact repository (data-model 006-O, 006-P, 006-Q; AP-32) [FR-174] [NFR-010] [NFR-034].
// Every DynamoDB access of the contacts domain lives here: keys, LSI1 name key, COUNTERS.contactsCount, the pet
// `primaryVetContactId` writes (no pet version bump, D10). No `Scan`. Every attribute name goes through
// `ExpressionAttributeNames`. Condition-failure items are read only through `platform/ddb-errors.ts`.
// Logs: ids and counts only, never a name, phone, email, address or website.
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_LANG,
  isSupportedLang,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n/langs';
import { GSI1_PREFIX, MAIN_INDEX, keys, lsi1, pk } from '@truffe-pet-health/shared/model/keys';
import { isConditionFailed, type transact } from '../pets/common.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { DEFAULT_HOME_COUNTRY } from '../platform/owner-context.ts';

/** A stored `VetContact` item (unmarshalled). */
export type ContactItem = PlainItem;

export type TransactItem = NonNullable<Parameters<typeof transact>[0]>[number];

const MAX_QUERY_PAGES = 5;

// ---------------------------------------------------------------------------
// Owner context: home country (phone region) and language (list sort locale), never cached
// ---------------------------------------------------------------------------

export interface ContactOwnerContext {
  homeCountry: string;
  language: SupportedLang;
}

export async function readContactOwner(
  sub: string,
  consistent = true,
): Promise<ContactOwnerContext> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: 'homeCountry, #lang',
      ExpressionAttributeNames: { '#lang': 'language' },
      ConsistentRead: consistent,
    }),
  );
  const item = out.Item as { homeCountry?: unknown; language?: unknown } | undefined;
  return {
    homeCountry:
      typeof item?.homeCountry === 'string' && item.homeCountry !== ''
        ? item.homeCountry
        : DEFAULT_HOME_COUNTRY,
    language: isSupportedLang(item?.language) ? item.language : DEFAULT_LANG,
  };
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

export interface ContactFields {
  clinicName?: string | undefined;
  vetName?: string | undefined;
  phone?: string | undefined;
  phoneE164?: string | undefined;
  email?: string | undefined;
  address?: string | undefined;
  website?: string | undefined;
  notes?: string | undefined;
  emergency: boolean;
}

/** The name behind the LSI1 key: `clinicName ?? vetName`. */
export const sortNameOf = (c: { clinicName?: unknown; vetName?: unknown }): string => {
  if (typeof c.clinicName === 'string' && c.clinicName !== '') return c.clinicName;
  return typeof c.vetName === 'string' ? c.vetName : '';
};

export const contactLsi1 = (
  c: { clinicName?: unknown; vetName?: unknown },
  contactId: string,
): string => lsi1.contactByName(sortNameOf(c), contactId).LSI1SK;

const withoutUndefined = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** The item written by create (version 1). */
export function buildContactItem(input: {
  sub: string;
  contactId: string;
  fields: ContactFields;
  now: string;
}): ContactItem {
  const { sub, contactId, fields, now } = input;
  return withoutUndefined({
    ...keys.vetContact(sub, contactId),
    LSI1SK: contactLsi1(fields, contactId),
    entityType: 'VetContact',
    ownerId: sub,
    contactId,
    clinicName: fields.clinicName,
    vetName: fields.vetName,
    phone: fields.phone,
    phoneE164: fields.phoneE164,
    email: fields.email,
    address: fields.address,
    website: fields.website,
    notes: fields.notes,
    emergency: fields.emergency,
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getContactItem(
  sub: string,
  contactId: string,
  consistent = true,
): Promise<ContactItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.vetContact(sub, contactId),
      ConsistentRead: consistent,
    }),
  );
  const item = out.Item;
  return item?.ownerId === sub && item.entityType === 'VetContact' ? item : undefined;
}

/** True when the contact exists in the caller's partition (a dangling `primaryVetContactId` reads as none). */
export async function contactExists(sub: string, contactId: string): Promise<boolean> {
  return (await getContactItem(sub, contactId)) !== undefined;
}

/** All contacts of the owner (LSI1 `begins_with CONTACT#`, <= 100 items, strongly consistent). */
export async function listContactItems(sub: string): Promise<ContactItem[]> {
  const items: ContactItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: 'PK = :pk AND begins_with(LSI1SK, :prefix)',
        ExpressionAttributeValues: { ':pk': pk.user(sub), ':prefix': 'CONTACT#' },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []).filter((i) => i.entityType === 'VetContact'));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

export interface PetPrimary {
  petId: string;
  primaryVetContactId?: string | undefined;
  status?: string | undefined;
}

/**
 * Pets of the owner with their primary vet (GSI1 `begins_with PET#`, eventually consistent, <= 20 active pets plus
 * archived ones). Pets being deleted are dropped.
 */
export async function listPetPrimaries(sub: string): Promise<PetPrimary[]> {
  const rows: PetPrimary[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)',
        ProjectionExpression: 'PK, primaryVetContactId, #status',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':pk': pk.user(sub), ':prefix': GSI1_PREFIX.pet },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) {
      const status = typeof item.status === 'string' ? item.status : undefined;
      if (status === 'deleting') continue;
      const pcid: unknown = item.primaryVetContactId;
      rows.push({
        petId: String(item.PK).replace(/^PET#/, ''),
        primaryVetContactId: typeof pcid === 'string' && pcid !== '' ? pcid : undefined,
        status,
      });
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return rows;
  }
  throw new ServiceUnavailableError();
}

/** Ids of the pets whose primary vet is `contactId`, from a `listPetPrimaries` result. */
export const petsNaming = (rows: readonly PetPrimary[], contactId: string): string[] =>
  rows.filter((r) => r.primaryVetContactId === contactId).map((r) => r.petId);

// ---------------------------------------------------------------------------
// Transaction items
// ---------------------------------------------------------------------------

/** `COUNTERS.contactsCount + 1`, refused at the maximum. */
export const countersIncrementItem = (sub: string, max: number): TransactItem => ({
  Update: {
    TableName: mainTableName(),
    Key: keys.userCounters(sub),
    UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #cc :one',
    ConditionExpression: 'attribute_not_exists(#cc) OR #cc < :max',
    ExpressionAttributeNames: { '#et': 'entityType', '#cc': 'contactsCount' },
    ExpressionAttributeValues: { ':et': 'UserCounters', ':one': 1, ':max': max },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

export const countersDecrementItem = (sub: string): TransactItem => ({
  Update: {
    TableName: mainTableName(),
    Key: keys.userCounters(sub),
    UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #cc :minus',
    ExpressionAttributeNames: { '#et': 'entityType', '#cc': 'contactsCount' },
    ExpressionAttributeValues: { ':et': 'UserCounters', ':minus': -1 },
  },
});

/** `Pet META SET primaryVetContactId` of an active pet owned by `sub`; no `version` change (D10). */
export const petSetPrimaryItem = (
  sub: string,
  petId: string,
  contactId: string,
  now: string,
): TransactItem => ({
  Update: {
    TableName: mainTableName(),
    Key: keys.pet(petId),
    UpdateExpression: 'SET #pvc = :cid, #updatedAt = :now',
    ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status = :active',
    ExpressionAttributeNames: {
      '#pvc': 'primaryVetContactId',
      '#updatedAt': 'updatedAt',
      '#ownerId': 'ownerId',
      '#status': 'status',
    },
    ExpressionAttributeValues: { ':cid': contactId, ':now': now, ':sub': sub, ':active': 'active' },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

const CLEAR_EXPRESSION = {
  UpdateExpression: 'SET #updatedAt = :now REMOVE #pvc',
  ConditionExpression: '#ownerId = :sub AND #pvc = :cid',
  ExpressionAttributeNames: {
    '#pvc': 'primaryVetContactId',
    '#updatedAt': 'updatedAt',
    '#ownerId': 'ownerId',
  },
};

/** `Pet META REMOVE primaryVetContactId` when it is still `contactId` (any pet status). */
export const petClearPrimaryItem = (
  sub: string,
  petId: string,
  contactId: string,
  now: string,
): TransactItem => ({
  Update: {
    TableName: mainTableName(),
    Key: keys.pet(petId),
    ...CLEAR_EXPRESSION,
    ExpressionAttributeValues: { ':cid': contactId, ':now': now, ':sub': sub },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

/** Stand-alone clear (delete clean-up, primary vet route). False when it was already cleared or replaced. */
export async function clearPetPrimary(
  sub: string,
  petId: string,
  contactId: string,
  now: string,
): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.pet(petId),
        ...CLEAR_EXPRESSION,
        ExpressionAttributeValues: { ':cid': contactId, ':now': now, ':sub': sub },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Patch
// ---------------------------------------------------------------------------

export const CONTACT_CONDITION =
  'attribute_exists(PK) AND #ownerId = :sub AND #version = :expected';

export interface ContactUpdate {
  /** Attributes to set (names, phone, E.164, emergency, texts, `LSI1SK`). */
  set: Record<string, unknown>;
  remove: readonly string[];
}

/** The stored item after the update (a transaction does not return it): same set, remove and version bump. */
export function applyContactUpdate(
  stored: ContactItem,
  update: ContactUpdate,
  nowIso: string,
): ContactItem {
  const out: ContactItem = {
    ...stored,
    ...update.set,
    updatedAt: nowIso,
    version: Number(stored.version) + 1,
  };
  for (const name of update.remove) delete out[name];
  return out;
}

/** `Update CONTACT#` of a patch, conditioned on the owner and the version, with `ALL_OLD` on failure. */
export function contactUpdateItem(input: {
  sub: string;
  contactId: string;
  expectedVersion: number;
  update: ContactUpdate;
  now: string;
}): TransactItem {
  const { sub, contactId, expectedVersion, update, now } = input;
  const names: Record<string, string> = {
    '#ownerId': 'ownerId',
    '#version': 'version',
    '#updatedAt': 'updatedAt',
  };
  const values: Record<string, unknown> = {
    ':sub': sub,
    ':expected': expectedVersion,
    ':one': 1,
    ':now': now,
  };
  const sets = ['#version = #version + :one', '#updatedAt = :now'];
  let n = 0;
  for (const [attr, value] of Object.entries(update.set)) {
    if (value === undefined) continue;
    names[`#f${n}`] = attr;
    values[`:f${n}`] = value;
    sets.push(`#f${n} = :f${n}`);
    n += 1;
  }
  const removes: string[] = [];
  for (const attr of update.remove) {
    names[`#f${n}`] = attr;
    removes.push(`#f${n}`);
    n += 1;
  }
  return {
    Update: {
      TableName: mainTableName(),
      Key: keys.vetContact(sub, contactId),
      UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`,
      ConditionExpression: CONTACT_CONDITION,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    },
  };
}

export function contactDeleteItem(input: {
  sub: string;
  contactId: string;
  expectedVersion: number;
}): TransactItem {
  return {
    Delete: {
      TableName: mainTableName(),
      Key: keys.vetContact(input.sub, input.contactId),
      ConditionExpression: CONTACT_CONDITION,
      ExpressionAttributeNames: { '#ownerId': 'ownerId', '#version': 'version' },
      ExpressionAttributeValues: { ':sub': input.sub, ':expected': input.expectedVersion },
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    },
  };
}

export const contactPutItem = (item: ContactItem): TransactItem => ({
  Put: {
    TableName: mainTableName(),
    Item: item,
    ConditionExpression: 'attribute_not_exists(PK)',
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

/** `ConditionCheck` that the contact exists (primary vet route, data-model section 2.5). */
export const contactCheckItem = (sub: string, contactId: string): TransactItem => ({
  ConditionCheck: {
    TableName: mainTableName(),
    Key: keys.vetContact(sub, contactId),
    ConditionExpression: 'attribute_exists(PK)',
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});
