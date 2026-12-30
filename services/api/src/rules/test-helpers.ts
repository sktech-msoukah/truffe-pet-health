// Fixtures of the rules service tests (not a test file): the bundled 2026.1 seed as stored content, a catalogue item,
// and an in-memory table behind the mocked DocumentClient (catalogue, VER items, pets, IDENT, LSI2 vaccinations).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { BatchGetCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { canonicalJson } from '@truffe-pet-health/shared/rules/version';

export const SEED = JSON.parse(
  readFileSync(
    new URL('../../../../packages/rules-engine/seed/eu-internal-2026.1.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;

export const SUB = 'sub-owner-0001';
export const PET = '01HZZZZZZZZZZZZZZZZZZZZZ01';

export interface StoredVersion {
  /** The `VER#` item as stored. */
  item: Record<string, unknown>;
  /** The catalogue entry. */
  entry: Record<string, unknown>;
}

/** Builds a stored version from content (default: the seed) with a correct checksum; `overrides` break it on purpose. */
export function makeVersion(
  versionId: string,
  effectiveFrom: string,
  content: Record<string, unknown> = SEED,
  overrides: { sha?: string; gz?: Uint8Array; publishedAt?: string } = {},
): StoredVersion {
  const [year, n] = versionId.split('.') as [string, string];
  const sortKey = `${year}.${n.padStart(4, '0')}`;
  const body = { ...content, effectiveFrom };
  const sha = createHash('sha256').update(canonicalJson(body)).digest('hex');
  const gz = overrides.gz ?? gzipSync(Buffer.from(JSON.stringify(body)));
  return {
    item: {
      PK: 'RULES#eu-internal',
      SK: `VER#${sortKey}`,
      entityType: 'RulesVersion',
      versionId,
      status: 'published',
      contentGz: gz,
      contentSha256: overrides.sha ?? sha,
      version: 5,
    },
    entry: {
      versionId,
      sortKey,
      effectiveFrom,
      publishedAt: overrides.publishedAt ?? `${effectiveFrom}T08:00:00.000Z`,
      publishedBy: 'staff-sub-secret',
      publishedByName: 'Staff Secret Name',
      contentSha256: sha,
      engineMajor: 1,
      withFailures: false,
      runId: '01JHRUNRUNRUNRUNRUNRUNRUN1',
    },
  };
}

export interface FakeDb {
  catalog: Record<string, unknown> | undefined;
  versions: Map<string, Record<string, unknown>>;
  /** Stale images returned by eventually consistent reads of a `VER#` item (strongly consistent reads see `versions`). */
  staleVersions: Map<string, Record<string, unknown>>;
  pets: Map<string, Record<string, unknown>>;
  idents: Map<string, Record<string, unknown>>;
  vaccinations: Map<string, Record<string, unknown>[]>;
  failQueryFor: Set<string>;
  /** Every `GetCommand` on a `VER#` item: `{ sk, consistent }`. */
  versionReads: { sk: string; consistent: boolean }[];
  catalogReads: number;
}

export function newDb(): FakeDb {
  return {
    catalog: undefined,
    versions: new Map(),
    staleVersions: new Map(),
    pets: new Map(),
    idents: new Map(),
    vaccinations: new Map(),
    failQueryFor: new Set(),
    versionReads: [],
    catalogReads: 0,
  };
}

export function catalogItem(
  versions: StoredVersion[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    PK: 'RULES#eu-internal',
    SK: 'CATALOG',
    entityType: 'RulesCatalog',
    packId: 'eu-internal',
    published: versions.map((v) => v.entry),
    usedVersions: versions.map((v) => v.entry.versionId),
    verification: {},
    catalogVersion: 3,
    ...extra,
  };
}

export function addVersions(db: FakeDb, versions: StoredVersion[], extra = {}): void {
  db.catalog = catalogItem(versions, extra);
  for (const v of versions) db.versions.set(String(v.item.SK), v.item);
}

export function addPet(
  db: FakeDb,
  petId = PET,
  meta: Record<string, unknown> = {},
  ident: Record<string, unknown> | null = { type: 'microchip', date: '2025-02-01' },
): void {
  db.pets.set(petId, {
    PK: `PET#${petId}`,
    SK: 'META',
    entityType: 'Pet',
    ownerId: SUB,
    status: 'active',
    species: 'dog',
    birthDate: '2025-01-01',
    birthDateApproximate: false,
    ...meta,
  });
  if (ident !== null) db.idents.set(petId, { PK: `PET#${petId}`, SK: 'IDENT', ...ident });
}

export function addVaccination(
  db: FakeDb,
  petId: string,
  recordId: string,
  date: string,
  extra: Record<string, unknown> = {},
): void {
  const list = db.vaccinations.get(petId) ?? [];
  list.push({ recordId, date, isRabies: true, ...extra });
  db.vaccinations.set(petId, list);
}

const petOf = (pk: unknown): string => String(pk).replace(/^PET#/, '');

/** Installs the fake table behind the mock: GetItem, BatchGetItem and the LSI2 Query. */
export function installDb(ddb: AwsClientStub<DynamoDBDocumentClient>, db: FakeDb): void {
  ddb
    .on(GetCommand)
    .callsFake((input: { Key: { PK: string; SK: string }; ConsistentRead?: boolean }) => {
      const { PK, SK } = input.Key;
      if (SK === 'CATALOG') {
        db.catalogReads += 1;
        return { Item: db.catalog };
      }
      if (SK.startsWith('VER#')) {
        db.versionReads.push({ sk: SK, consistent: input.ConsistentRead === true });
        const stale = input.ConsistentRead === true ? undefined : db.staleVersions.get(SK);
        return { Item: stale ?? db.versions.get(SK) };
      }
      if (SK === 'META') return { Item: db.pets.get(petOf(PK)) };
      if (SK === 'IDENT') return { Item: db.idents.get(petOf(PK)) };
      return {};
    });
  ddb
    .on(BatchGetCommand)
    .callsFake((input: { RequestItems: Record<string, { Keys: { PK: string }[] }> }) => {
      const [table, req] = Object.entries(input.RequestItems)[0] as [
        string,
        { Keys: { PK: string }[] },
      ];
      const found = req.Keys.map((k) => db.idents.get(petOf(k.PK))).filter((i) => i !== undefined);
      return { Responses: { [table]: found } };
    });
  ddb.on(QueryCommand).callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
    const petId = petOf(input.ExpressionAttributeValues[':pk']);
    if (db.failQueryFor.has(petId)) throw new Error('boom');
    return { Items: db.vaccinations.get(petId) ?? [] };
  });
}
