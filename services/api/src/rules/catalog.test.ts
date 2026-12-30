// Tests of the rules catalogue and content loader (009 D3 to D5, CL-08, CL-14, data-model 009 F-12, AP-36) [FR-152]
// [FR-169] [NFR-004].
import { gzipSync } from 'node:zlib';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  MAX_INFLATED_BYTES,
  RulesContentInvalid,
  loadContent,
  parseCatalogItem,
  readCatalog,
  resetRulesCaches,
  resolveEngineVersion,
  selectForDate,
  setCatalogClock,
  type CatalogEntry,
} from './catalog.ts';
import { SEED, addVersions, installDb, makeVersion, newDb, type FakeDb } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let db: FakeDb;
let clock = 1_000_000;

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  resetRulesCaches();
  clock = 1_000_000;
  setCatalogClock(() => clock);
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => expectAllCommandsSafe(ddb));

const entryOf = (v: ReturnType<typeof makeVersion>): CatalogEntry =>
  parseCatalogItem({ published: [v.entry] }, 'eu-internal').published[0]!;

describe('readCatalog', () => {
  it('[FR-152] an absent item means nothing published', async () => {
    const catalog = await readCatalog();
    expect(catalog.published).toEqual([]);
    expect(catalog.draft).toBeNull();
  });

  it('[CL-14] is cached for 10 s then re-read lazily, without a timer', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    await readCatalog();
    clock += 9_999;
    await readCatalog();
    expect(db.catalogReads).toBe(1);
    clock += 1;
    await readCatalog();
    expect(db.catalogReads).toBe(2);
  });

  it('reads eventually consistent by default and strongly consistent on request (bypassing the cache)', async () => {
    addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
    await readCatalog();
    await readCatalog({ consistent: true });
    expect(db.catalogReads).toBe(2);
    const reads = ddb
      .calls()
      .map((c) => (c.args[0] as { input: { ConsistentRead?: boolean } }).input);
    expect(reads.map((r) => r.ConsistentRead)).toEqual([false, true]);
  });

  it('does not cache a failed read', async () => {
    ddb.reset();
    ddb.on(GetCommand).rejectsOnce(new Error('throttled')).resolves({});
    await expect(readCatalog()).rejects.toThrow('throttled');
    await expect(readCatalog()).resolves.toBeDefined();
  });

  it('[F-02] maps versionId, treats a NULL draft like an absent one, ignores unknown attributes', () => {
    const v = makeVersion('2026.1', '2026-04-22');
    const c = parseCatalogItem(
      {
        published: [v.entry, { broken: true }],
        draft: null,
        verification: { '2026.1': { 'RULE-RAB-3': { date: '2027-03-01', by: 'x', byName: 'Y' } } },
        catalogVersion: 7,
        extra: 1,
      },
      'eu-internal',
    );
    expect(c.published.map((e) => e.versionId)).toEqual(['2026.1']);
    expect(c.draft).toBeNull();
    expect(c.verification['2026.1']?.['RULE-RAB-3']?.date).toBe('2027-03-01');
    expect(c.catalogVersion).toBe(7);
  });
});

describe('selectForDate', () => {
  it('[FR-169] picks the version in force on the date, else the current one, never a draft', () => {
    const a = makeVersion('2026.1', '2026-04-22');
    const b = makeVersion('2027.1', '2027-06-01');
    const catalog = parseCatalogItem(
      { published: [a.entry, b.entry], draft: { versionId: '2027.2', sortKey: '2027.0002' } },
      'eu-internal',
    );
    expect(selectForDate(catalog, '2027-07-01', '2027-07-01')?.entry.versionId).toBe('2027.1');
    expect(selectForDate(catalog, '2026-12-01', '2027-07-01')?.entry.versionId).toBe('2026.1');
    const before = selectForDate(catalog, '2026-01-01', '2027-07-01');
    expect(before).toMatchObject({ selection: 'current_fallback' });
    expect(before?.entry.versionId).toBe('2027.1');
  });

  it('returns null when nothing is published', () => {
    expect(selectForDate(parseCatalogItem(undefined, 'eu-internal'), '2026-01-01')).toBeNull();
  });
});

describe('loadContent', () => {
  it('[NFR-004] loads, validates and caches the content by checksum', async () => {
    const v = makeVersion('2026.1', '2026-04-22');
    addVersions(db, [v]);
    const entry = entryOf(v);
    const first = await loadContent(entry);
    expect(first.packId).toBe('eu-internal');
    expect(await loadContent(entry)).toBe(first);
    expect(db.versionReads).toHaveLength(1);
    // another entry with the same checksum shares the cache
    expect(await loadContent({ ...entry, versionId: '2026.9' })).toBe(first);
    expect(db.versionReads).toHaveLength(1);
  });

  it('[F-12] a stale EC image (other checksum) is retried once with a strongly consistent read', async () => {
    const v = makeVersion('2026.1', '2026-04-22');
    addVersions(db, [v]);
    db.staleVersions.set(String(v.item.SK), {
      ...v.item,
      contentSha256: 'f'.repeat(64),
      status: 'draft',
    });
    const content = await loadContent(entryOf(v));
    expect(content.effectiveFrom).toBe('2026-04-22');
    expect(db.versionReads.map((r) => r.consistent)).toEqual([false, true]);
  });

  it('[CL-14] a corrupt checksum fails after one SC retry with RulesContentInvalid', async () => {
    const v = makeVersion('2026.1', '2026-04-22', SEED, { sha: 'a'.repeat(64) });
    addVersions(db, [v]);
    await expect(loadContent(entryOf(v))).rejects.toBeInstanceOf(RulesContentInvalid);
    expect(db.versionReads.map((r) => r.consistent)).toEqual([false, true]);
  });

  it('[NFR-013] [CR-09] a gzip that inflates beyond the 8 MB cap is unreadable_content, not inflated', async () => {
    // valid JSON of 9 MB that compresses to a few KB: without the cap it would inflate and fail later on the checksum
    const bomb = gzipSync(Buffer.from(`{"a":"${'x'.repeat(9 * 1024 * 1024)}"}`));
    expect(bomb.length).toBeLessThan(300 * 1024);
    const v = makeVersion('2026.1', '2026-04-22', SEED, { gz: bomb });
    addVersions(db, [v]);
    await expect(loadContent(entryOf(v))).rejects.toMatchObject({ reason: 'unreadable_content' });
    expect(MAX_INFLATED_BYTES).toBe(8 * 1024 * 1024);
  });

  it('rejects content that is not gzip, not valid for the schema, or from a newer engine major', async () => {
    const bad = makeVersion('2026.1', '2026-04-22', SEED, { gz: Buffer.from('not gzip') });
    addVersions(db, [bad]);
    await expect(loadContent(entryOf(bad))).rejects.toMatchObject({ reason: 'unreadable_content' });

    const schema = makeVersion('2026.2', '2026-05-01', { schemaVersion: 1, packId: 'eu-internal' });
    addVersions(db, [schema]);
    await expect(loadContent(entryOf(schema))).rejects.toMatchObject({ reason: 'schema' });

    const major = makeVersion('2026.3', '2026-06-01');
    await expect(loadContent({ ...entryOf(major), engineMajor: 99 })).rejects.toMatchObject({
      reason: 'engine_major',
    });
  });

  it('a missing VER item is invalid', async () => {
    const v = makeVersion('2026.1', '2026-04-22');
    await expect(loadContent(entryOf(v))).rejects.toMatchObject({ reason: 'missing_item' });
  });
});

describe('resolveEngineVersion', () => {
  it('[F-02] maps versionId to the engine version and carries the verification overlay', async () => {
    const v = makeVersion('2026.1', '2026-04-22');
    addVersions(db, [v], {
      verification: { '2026.1': { 'RULE-RAB-3': { date: '2027-03-01', by: 's', byName: 'N' } } },
    });
    const catalog = await readCatalog();
    const version = await resolveEngineVersion(catalog, '2026-06-01', '2026-06-01');
    expect(version).toMatchObject({
      packId: 'eu-internal',
      version: '2026.1',
      selection: 'effective',
      effectiveFrom: '2026-04-22',
      verifications: { 'RULE-RAB-3': '2027-03-01' },
    });
  });

  it('returns null when nothing is published', async () => {
    const catalog = await readCatalog();
    expect(await resolveEngineVersion(catalog, '2026-06-01')).toBeNull();
  });
});
