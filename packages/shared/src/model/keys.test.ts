import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_SHARDS,
  DATA_REGISTRY,
  ENTITY_TYPES,
  GSI1_PREFIX,
  HEALTH_RECORD_CATEGORIES,
  ID_SCOPES,
  SERIES_KIND_VALUES,
  KeyFormatError,
  type ProfileStatus,
  type RegistryEntry,
  SK_PREFIX,
  SLOT_MINUTES,
  SLOT_SHARDS,
  TTL_SECONDS,
  auditIndexKeys,
  dateSeg,
  documentS3Keys,
  documentSortDate,
  parseDocumentStagingKey,
  parseImportStagingKey,
  s3Keys,
  ttl,
  decodeOccurrenceRef,
  encodeOccurrenceRef,
  fnv1a32,
  gsi1,
  gsi2,
  isExpired,
  keys,
  leadSeg,
  lsi1,
  lsi2,
  monthOf,
  monthSeg,
  nextSlotAfter,
  normaliseIdNumber,
  normaliseName,
  notificationIdAt,
  parseLeadSeg,
  padSeq,
  pk,
  rulesVersionSortKey,
  seg,
  sendSlot,
  slotFloor,
  slotSeg,
  slotShard,
  slotsBetween,
  slotToDate,
  ttlFrom,
  type OccurrenceRef,
} from './keys';

const SUB = '5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f5f60';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const SERIES = '01JDX6A0R3MS7Z2C1B4E5F6G7H';
const OCC: OccurrenceRef = { petId: PET, seriesId: SERIES, seq: 3 };

describe('[PFR-021] segment validation and KeyFormatError', () => {
  it('[PFR-021] seg accepts a normal segment and returns it unchanged', () => {
    expect(seg('abc-123', 'x')).toBe('abc-123');
    expect(seg('a'.repeat(512), 'x')).toHaveLength(512);
  });

  it('[PFR-021] seg rejects empty, too long, "#" and control characters with KeyFormatError', () => {
    expect(() => seg('', 'thing')).toThrow(KeyFormatError);
    expect(() => seg('', 'thing')).toThrow('thing must be 1..512 characters');
    expect(() => seg('a'.repeat(513), 'thing')).toThrow(KeyFormatError);
    expect(() => seg('a#b', 'thing')).toThrow("thing must not contain '#'");
    expect(() => seg('a\nb', 'thing')).toThrow('control characters');
    expect(() => seg('a\u007fb', 'thing')).toThrow('control characters');
    expect(() => seg('a\u001fb', 'thing')).toThrow(KeyFormatError);
  });

  it('[PFR-021] KeyFormatError is an Error with its own name', () => {
    const err = new KeyFormatError('boom');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('KeyFormatError');
    expect(err.message).toBe('boom');
  });

  it('[PFR-021] builders reject injected separators in ids', () => {
    expect(() => keys.userProfile('a#b')).toThrow(KeyFormatError);
    expect(() => keys.pet('')).toThrow(KeyFormatError);
  });
});

describe('[PFR-021] date, month and slot helpers', () => {
  it('[PFR-021] dateSeg / monthSeg / slotSeg accept valid values and reject others', () => {
    expect(dateSeg('2026-11-28')).toBe('2026-11-28');
    expect(monthSeg('2026-11')).toBe('2026-11');
    expect(slotSeg('2026-11-28T08:05')).toBe('2026-11-28T08:05');
    expect(() => dateSeg('2026-1-28')).toThrow('date must be YYYY-MM-DD');
    expect(() => dateSeg('2026-11-28', 'day')).not.toThrow();
    expect(() => dateSeg('x', 'day')).toThrow('day must be YYYY-MM-DD');
    expect(() => monthSeg('2026-11-28')).toThrow('month must be YYYY-MM');
    expect(() => monthSeg('26-11', 'm')).toThrow('m must be YYYY-MM');
    expect(() => slotSeg('2026-11-28T08:05:00Z')).toThrow(KeyFormatError);
    expect(() => slotSeg('2026-11-28')).toThrow(KeyFormatError);
  });

  it('[PFR-021] monthOf extracts the month of a date or an ISO instant and rejects garbage', () => {
    expect(monthOf('2026-11-28')).toBe('2026-11');
    expect(monthOf('2026-12-01T00:00:00Z')).toBe('2026-12');
    expect(() => monthOf('bad')).toThrow(KeyFormatError);
  });

  it('[PFR-021] padSeq pads, honours width and rejects invalid sequences', () => {
    expect(padSeq(0)).toBe('000000');
    expect(padSeq(3)).toBe('000003');
    expect(padSeq(999999)).toBe('999999');
    expect(padSeq(7, 3)).toBe('007');
    expect(() => padSeq(1_000_000)).toThrow('sequence exceeds 6 digits');
    expect(() => padSeq(-1)).toThrow('non-negative integer');
    expect(() => padSeq(1.5)).toThrow(KeyFormatError);
    expect(() => padSeq(Number.NaN)).toThrow(KeyFormatError);
  });

  it('[PFR-021] padSeq output sorts lexicographically like the numbers', () => {
    const sorted = [1, 2, 10, 100, 99999].map((n) => padSeq(n));
    expect([...sorted].sort()).toEqual(sorted);
  });

  it('[PFR-021] leadSeg encodes day leads and overdue follow-ups', () => {
    expect(leadSeg(0)).toBe('L000');
    expect(leadSeg(7)).toBe('L007');
    expect(leadSeg(30)).toBe('L030');
    expect(leadSeg(60)).toBe('L060');
    expect(leadSeg('F1')).toBe('F001');
    expect(leadSeg('F7')).toBe('F007');
  });
});

describe('[PFR-021] normalisation helpers', () => {
  it('[PFR-021] normaliseName strips diacritics, lowercases and collapses punctuation', () => {
    expect(normaliseName('Clinique Vétérinaire  de l’Étoile!')).toBe(
      'clinique veterinaire de l etoile',
    );
    expect(normaliseName("  --Dr. O'Neil--  ")).toBe('dr o neil');
  });

  it('[PFR-021] normaliseName falls back to "_" and truncates at 120 chars', () => {
    expect(normaliseName('!!!')).toBe('_');
    expect(normaliseName('')).toBe('_');
    expect(normaliseName('a'.repeat(300))).toHaveLength(120);
  });

  it('[PFR-021] normaliseIdNumber upper-cases and removes spaces, dots and dashes', () => {
    expect(normaliseIdNumber('250 26.8-0abc')).toBe('250268' + '0ABC');
    expect(() => normaliseIdNumber('')).toThrow(KeyFormatError);
    expect(() => normaliseIdNumber('12#3')).toThrow(KeyFormatError);
  });

  it('[PFR-021] rulesVersionSortKey pads the minor part and rejects bad versions', () => {
    expect(rulesVersionSortKey('2026.1')).toBe('2026.0001');
    expect(rulesVersionSortKey('2026.12')).toBe('2026.0012');
    expect(rulesVersionSortKey('2026.0002')).toBe('2026.0002');
    expect(() => rulesVersionSortKey('26.1')).toThrow(KeyFormatError);
    expect(() => rulesVersionSortKey('2026.12345')).toThrow(KeyFormatError);
    expect(() => rulesVersionSortKey('2026')).toThrow("rules version must look like '2026.1'");
  });
});

describe('[PFR-021] notification slots are UTC and DST-neutral', () => {
  it('[PFR-021] slot constants match ADR-0006', () => {
    expect(SLOT_MINUTES).toBe(5);
    expect(SLOT_SHARDS).toBe(4);
    expect(AUDIT_SHARDS).toBe(1);
  });

  it('[PFR-021] slotFloor floors to 5 minutes in UTC', () => {
    expect(slotFloor(new Date('2026-11-28T08:07:42.500Z'))).toBe('2026-11-28T08:05');
    expect(slotFloor(new Date('2026-11-28T08:05:00.000Z'))).toBe('2026-11-28T08:05');
    expect(slotFloor(new Date('2026-11-28T23:59:59.999Z'))).toBe('2026-11-28T23:55');
    expect(slotFloor(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00');
  });

  it('[PFR-021] slotFloor rejects an invalid Date', () => {
    expect(() => slotFloor(new Date('nope'))).toThrow('invalid date');
  });

  it('[PFR-021] nextSlotAfter is strictly after now, even on a slot boundary', () => {
    expect(nextSlotAfter(new Date('2026-11-28T08:05:00.000Z'))).toBe('2026-11-28T08:10');
    expect(nextSlotAfter(new Date('2026-11-28T08:07:00Z'))).toBe('2026-11-28T08:10');
    expect(nextSlotAfter(new Date('2026-11-28T23:58:00Z'))).toBe('2026-11-29T00:00');
  });

  it('[PFR-021] sendSlot keeps a future slot and moves past or current slots to the next one', () => {
    const now = new Date('2026-11-28T08:07:00Z');
    expect(sendSlot(new Date('2026-11-28T09:00:00Z'), now)).toBe('2026-11-28T09:00');
    expect(sendSlot(new Date('2026-11-28T08:10:00Z'), now)).toBe('2026-11-28T08:10');
    // same slot as now: not after now, so next slot
    expect(sendSlot(new Date('2026-11-28T08:06:00Z'), now)).toBe('2026-11-28T08:10');
    // in the past: next slot
    expect(sendSlot(new Date('2026-11-27T08:00:00Z'), now)).toBe('2026-11-28T08:10');
  });

  it('[PFR-021] slotToDate round-trips and rejects malformed slots', () => {
    const slot = '2026-11-28T08:05';
    expect(slotToDate(slot).toISOString()).toBe('2026-11-28T08:05:00.000Z');
    expect(slotFloor(slotToDate(slot))).toBe(slot);
    expect(() => slotToDate('2026-11-28 08:05')).toThrow(KeyFormatError);
  });

  it('[PFR-021] slotsBetween lists (from, to] oldest first', () => {
    expect(slotsBetween('2026-11-28T08:00', '2026-11-28T08:15')).toEqual([
      '2026-11-28T08:05',
      '2026-11-28T08:10',
      '2026-11-28T08:15',
    ]);
    expect(slotsBetween('2026-11-28T08:00', '2026-11-28T08:00')).toEqual([]);
    expect(slotsBetween('2026-11-28T08:10', '2026-11-28T08:00')).toEqual([]);
  });

  it('[PFR-021] slotsBetween crosses midnight and covers 24 h with 288 slots', () => {
    const slots = slotsBetween('2026-11-28T23:55', '2026-11-29T00:05');
    expect(slots).toEqual(['2026-11-29T00:00', '2026-11-29T00:05']);
    expect(slotsBetween('2026-11-28T00:00', '2026-11-29T00:00')).toHaveLength(288);
  });

  it('[PFR-021] slots stay contiguous across the Europe/Paris spring-forward night (UTC, no gap)', () => {
    // 2026-03-29 01:00 UTC is when Paris jumps from 02:00 to 03:00 local.
    const slots = slotsBetween('2026-03-29T00:55', '2026-03-29T01:10');
    expect(slots).toEqual(['2026-03-29T01:00', '2026-03-29T01:05', '2026-03-29T01:10']);
    expect(slotsBetween('2026-03-29T00:00', '2026-03-30T00:00')).toHaveLength(288);
  });

  it('[PFR-021] slots stay contiguous across the autumn fall-back night (no duplicate slot)', () => {
    // 2026-10-25 01:00 UTC is when Paris goes back from 03:00 to 02:00 local.
    const slots = slotsBetween('2026-10-24T23:55', '2026-10-25T01:10');
    expect(new Set(slots).size).toBe(slots.length);
    expect(slots).toHaveLength(15);
    expect(slotsBetween('2026-10-25T00:00', '2026-10-26T00:00')).toHaveLength(288);
  });
});

describe('[PFR-021] slotShard determinism', () => {
  it('[PFR-021] fnv1a32 matches the published FNV-1a test vectors', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });

  it('[PFR-021] slotShard is deterministic and within 0..SLOT_SHARDS-1', () => {
    expect(slotShard(SUB)).toBe(slotShard(SUB));
    const seen = new Set<number>();
    for (let i = 0; i < 500; i += 1) {
      const s = slotShard(`user-${i}`);
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(SLOT_SHARDS);
      seen.add(s);
    }
    expect(seen.size).toBe(SLOT_SHARDS);
  });

  it('[PFR-021] slotShard honours a custom shard count', () => {
    expect(slotShard(SUB, 1)).toBe(0);
    expect(slotShard(SUB, 16)).toBe(fnv1a32(SUB) % 16);
  });

  it('[PFR-021] gsi2.slot puts all entries of one user in the same shard partition', () => {
    const a = gsi2.slot('2026-11-28T08:05', SUB, 'NE#a');
    const b = gsi2.slot('2026-11-28T08:05', SUB, 'NE#b');
    expect(a.GSI2PK).toBe(b.GSI2PK);
    expect(a.GSI2PK).toBe(`SLOT#2026-11-28T08:05#${slotShard(SUB)}`);
    expect(a.GSI2SK).toBe(`${SUB}#NE#a`);
    expect(gsi2.slotPartition('2026-11-28T08:05', 2)).toBe('SLOT#2026-11-28T08:05#2');
    expect(() => gsi2.slot('bad', SUB, 'NE#a')).toThrow(KeyFormatError);
  });
});

describe('[PFR-021] occurrence references', () => {
  it('[PFR-021] encode/decode round-trip', () => {
    const id = encodeOccurrenceRef(OCC);
    expect(id).toBe(`${PET}.${SERIES}.000003`);
    expect(decodeOccurrenceRef(id)).toEqual(OCC);
  });

  it('[PFR-021] decodeOccurrenceRef rejects malformed ids with KeyFormatError', () => {
    expect(() => decodeOccurrenceRef('a.b')).toThrow('invalid occurrence id');
    expect(() => decodeOccurrenceRef('a.b.12')).toThrow(KeyFormatError);
    expect(() => decodeOccurrenceRef('a.b.00000x')).toThrow(KeyFormatError);
    expect(() => decodeOccurrenceRef('a.b.000001.x')).toThrow(KeyFormatError);
    expect(() => decodeOccurrenceRef('')).toThrow(KeyFormatError);
    expect(() => decodeOccurrenceRef('.b.000001')).toThrow(KeyFormatError);
  });

  it('[PFR-021] encodeOccurrenceRef validates its segments', () => {
    expect(() => encodeOccurrenceRef({ ...OCC, petId: 'a#b' })).toThrow(KeyFormatError);
    expect(() => encodeOccurrenceRef({ ...OCC, seq: -1 })).toThrow(KeyFormatError);
  });
});

describe('[PFR-021] TTL helpers', () => {
  const from = new Date('2026-11-28T08:00:00.900Z');

  it('[PFR-021] ttlFrom returns epoch seconds plus the delta, floored', () => {
    expect(ttlFrom(from, 0)).toBe(Math.floor(from.getTime() / 1000));
    expect(ttlFrom(new Date(0), TTL_SECONDS.lockout)).toBe(86_400);
    expect(ttlFrom(from, 60) - ttlFrom(from, 0)).toBe(60);
  });

  it('[PFR-021] isExpired treats undefined as never expiring and compares in seconds', () => {
    const now = new Date('2026-11-28T08:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);
    expect(isExpired(undefined, now)).toBe(false);
    expect(isExpired(nowSec + 1, now)).toBe(false);
    expect(isExpired(nowSec, now)).toBe(true);
    expect(isExpired(nowSec - 1, now)).toBe(true);
  });

  it('[PFR-021] TTL_SECONDS carries the documented retention periods', () => {
    expect(TTL_SECONDS.exportGate).toBe(25 * 3600);
    expect(TTL_SECONDS.notification).toBe(396 * 86_400);
    expect(TTL_SECONDS.audit).toBe(365 * 86_400);
    expect(TTL_SECONDS.deletionEvidence).toBe(3 * 365 * 86_400);
  });
});

describe('[PFR-021] ENTITY_TYPES and DATA_REGISTRY', () => {
  it('[FR-005] EmailCapFlag is a global singleton key', () => {
    expect(keys.emailCapFlag()).toEqual({ PK: 'SYSTEM#EMAIL_CAP', SK: 'EMAIL_CAP' });
    expect(DATA_REGISTRY.EmailCapFlag.location).toBe('global');
  });

  it('[PFR-021] ENTITY_TYPES has no duplicates', () => {
    expect(new Set(ENTITY_TYPES).size).toBe(ENTITY_TYPES.length);
  });

  it('[PFR-021] every ENTITY_TYPES entry is present in DATA_REGISTRY and vice versa', () => {
    for (const t of ENTITY_TYPES) {
      expect(DATA_REGISTRY[t], `missing registry entry for ${t}`).toBeDefined();
    }
    expect(Object.keys(DATA_REGISTRY).sort()).toEqual([...ENTITY_TYPES].sort());
  });

  it('[PFR-021] every registry entry states location, export flag and purge rule', () => {
    for (const t of ENTITY_TYPES) {
      const e = DATA_REGISTRY[t];
      expect(typeof e.exported).toBe('boolean');
      expect(e.purge.length).toBeGreaterThan(0);
      expect(e.location.length).toBeGreaterThan(0);
    }
  });
});

describe('[FR-018] [FR-020] [FR-024] [FR-027] [NFR-020] 002 key deltas', () => {
  const GUID = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d'; // Cognito GUID, not an RFC 9562 UUID
  it('[FR-018] PendingEmailChange key, registry entry and 24 h TTL', () => {
    expect(keys.pendingEmailChange(GUID)).toEqual({ PK: `USER#${GUID}`, SK: 'EMAILCHANGE' });
    expect(ENTITY_TYPES).toContain('PendingEmailChange');
    expect(DATA_REGISTRY.PendingEmailChange).toEqual({
      location: 'user-partition',
      exported: false,
      purge: 'Query USER#<sub>',
    });
    expect(TTL_SECONDS.pendingEmailChange).toBe(86_400);
  });
  it('[FR-029] [FR-024] LegalNoticeMarker key is built by keys.legalNotice, purged with the user partition', () => {
    expect(keys.legalNotice(GUID, 'terms', 2)).toEqual({
      PK: `USER#${GUID}`,
      SK: 'LEGALNOTICE#terms#0002',
    });
    expect(keys.legalNotice(GUID, 'privacy', 12).SK).toBe('LEGALNOTICE#privacy#0012');
    expect(() => keys.legalNotice(GUID, 'te#rms', 2)).toThrow(KeyFormatError);
    expect(() => keys.legalNotice(GUID, 'terms', 1.5)).toThrow(KeyFormatError);
    expect(SK_PREFIX.legalNotice).toBe('LEGALNOTICE#');
    expect(ENTITY_TYPES).toContain('LegalNoticeMarker');
    expect(DATA_REGISTRY.LegalNoticeMarker).toEqual({
      location: 'user-partition',
      exported: false,
      purge: 'Query USER#<sub>',
    });
  });
  it('[FR-027] [NFR-020] LegalDocumentVersion is gone (ADR-0018)', () => {
    expect(ENTITY_TYPES as readonly string[]).not.toContain('LegalDocumentVersion');
    expect(Object.keys(DATA_REGISTRY)).not.toContain('LegalDocumentVersion');
    expect('legal' in pk).toBe(false);
    expect('legalDocumentVersion' in keys).toBe(false);
  });
  it('[FR-024] gsi2.purgePending is the sparse PURGEPENDING bucket', () => {
    expect(gsi2.purgePending('2026-12-22T10:00:00Z', 'ab12')).toEqual({
      GSI2PK: 'PURGEPENDING',
      GSI2SK: '2026-12-22T10:00:00Z#ab12',
    });
    expect(() => gsi2.purgePending('x', 'a#b')).toThrow(KeyFormatError);
  });
  it('[FR-021] gsi2.exportPending is the sparse EXPORTPENDING bucket', () => {
    expect(gsi2.exportPending('2026-12-22T10:00:00Z', 'E1')).toEqual({
      GSI2PK: 'EXPORTPENDING',
      GSI2SK: '2026-12-22T10:00:00Z#E1',
    });
    expect(() => gsi2.exportPending('x', 'a#b')).toThrow(KeyFormatError);
  });
  it('[FR-020] [FR-024] audit targets export, deletion and legal and ProfileStatus values', () => {
    expect(auditIndexKeys.byTarget('export', 'e1', 't', 'a').GSI2PK).toBe('TARGET#export#e1');
    expect(auditIndexKeys.byTarget('deletion', 'h', 't', 'a').GSI2PK).toBe('TARGET#deletion#h');
    expect(auditIndexKeys.byTarget('legal', 'terms-2', 't', 'a').GSI2PK).toBe(
      'TARGET#legal#terms-2',
    );
    const statuses: ProfileStatus[] = ['active', 'disabled', 'deleting'];
    expect(statuses).toHaveLength(3);
  });
  it('[FR-020] RegistryEntry accepts an optional files descriptor', () => {
    const entry: RegistryEntry = {
      location: 'user-partition',
      exported: true,
      purge: 'x',
      files: { bucket: 'documents', keyAttribute: 's3Key', archivePath: () => 'files/x' },
    };
    expect(entry.files?.archivePath({})).toBe('files/x');
  });
});

describe('[PFR-021] builders produce the formats of data-model section 4', () => {
  it('[PFR-021] partition keys', () => {
    expect(pk.user(SUB)).toBe(`USER#${SUB}`);
    expect(pk.pet(PET)).toBe(`PET#${PET}`);
    expect(pk.import('imp1')).toBe('IMPORT#imp1');
    expect(pk.rules('eu-internal')).toBe('RULES#eu-internal');
    expect(pk.config('ai')).toBe('CONFIG#ai');
    expect(pk.config('app')).toBe('CONFIG#app');
    expect(pk.aiSpend('2026-11')).toBe('AISPEND#2026-11');
    expect(pk.metrics('2026-11')).toBe('METRICS#2026-11');
    expect(pk.system()).toBe('SYS#JOBS');
    expect(pk.rate('signup-ip', 'hash')).toBe('RATE#signup-ip#hash');
    expect(pk.deletionEvidence('ps1')).toBe('DELETION#ps1');
    expect(pk.calendarFeedLookup('th')).toBe('ICS#th');
    expect(pk.shareInvite('th')).toBe('INVITE#th');
    expect(pk.idempotency('fn')).toBe('IDEMP#fn');
    expect(pk.auditDay('2026-11-28', 0)).toBe('AUDIT#2026-11-28#0');
    expect(() => pk.aiSpend('2026-11-28')).toThrow(KeyFormatError);
    expect(() => pk.auditDay('bad', 0)).toThrow(KeyFormatError);
  });

  it('[PFR-021] SK prefixes and GSI1 prefixes', () => {
    expect(SK_PREFIX.consent).toBe('CONSENT#');
    expect(SK_PREFIX.occurrence).toBe('OCC#');
    expect(SK_PREFIX.notificationEntry).toBe('NE#');
    expect(GSI1_PREFIX.activePet).toBe('PET#active#');
    expect(GSI1_PREFIX.agendaPending).toBe('AGD#P#');
    expect(GSI1_PREFIX.agendaHistory).toBe('AGD#H#');
    expect(GSI1_PREFIX.identificationNumber('250 268')).toBe('CHIP#250268#');
  });

  it('[PFR-021] user partition primary keys', () => {
    const u = `USER#${SUB}`;
    expect(keys.userProfile(SUB)).toEqual({ PK: u, SK: 'PROFILE' });
    expect(keys.userCounters(SUB)).toEqual({ PK: u, SK: 'COUNTERS' });
    expect(keys.userActivity(SUB)).toEqual({ PK: u, SK: 'ACTIVITY' });
    expect(keys.signInLockout(SUB)).toEqual({ PK: u, SK: 'LOCKOUT' });
    expect(keys.exportGate(SUB)).toEqual({ PK: u, SK: 'EXPORTGATE' });
    expect(keys.consentRecord(SUB, 'terms', '2026-11-20T10:01:00Z').SK).toBe(
      'CONSENT#terms#2026-11-20T10:01:00Z',
    );
    expect(keys.document(SUB, 'd1').SK).toBe('DOC#d1');
    expect(keys.vetContact(SUB, 'c1').SK).toBe('CONTACT#c1');
    expect(keys.travelPlan(SUB, 't1').SK).toBe('TRIP#t1');
    expect(keys.checkResult(SUB, 't1', '2026-11-28T08:00:00Z').SK).toBe(
      'TRIP#t1#RES#2026-11-28T08:00:00Z',
    );
    expect(keys.sentMarker(SUB, '2027-02-12T08:00', 'email')).toEqual({
      PK: u,
      SK: 'SENT#2027-02-12T08:00#email',
    });
    expect(keys.notification(SUB, 'n1').SK).toBe('NOTIF#n1');
    expect(keys.aiQuotaUsage(SUB, '2026-11').SK).toBe('QUOTA#2026-11');
    expect(keys.monthlyActive(SUB, '2026-11').SK).toBe('ACTIVE#2026-11');
    expect(keys.dataExport(SUB, 'e1').SK).toBe('EXPORT#e1');
    expect(keys.summaryJob(SUB, 'j1').SK).toBe('SUMMARY#j1');
    expect(keys.feedback(SUB, 'f1').SK).toBe('FEEDBACK#f1');
    expect(keys.calendarFeed(SUB, 'cf1').SK).toBe('ICS#cf1');
    expect(keys.pushDevice(SUB, 'dev1').SK).toBe('DEVICE#dev1');
    expect(() => keys.sentMarker(SUB, 'bad', 'email')).toThrow(KeyFormatError);
    expect(() => keys.aiQuotaUsage(SUB, '2026')).toThrow(KeyFormatError);
  });

  it('[PFR-021] notification entry and digest keys', () => {
    expect(keys.notificationEntry(SUB, OCC, 30)).toEqual({
      PK: `USER#${SUB}`,
      SK: `NE#${PET}#${SERIES}#000003#L030`,
    });
    expect(keys.notificationEntry(SUB, OCC, 'F7').SK).toMatch(/#000003#F007$/);
    expect(keys.notificationEntry(SUB, OCC, 'SNOOZE').SK).toMatch(/#000003#S001$/);
    expect(keys.digestEntry(SUB, '2026-11-30').SK).toBe('NE#DIGEST#2026-11-30');
    expect(() => keys.digestEntry(SUB, '30-11-2026')).toThrow(KeyFormatError);
  });

  it('[PFR-021] pet partition primary keys', () => {
    const p = `PET#${PET}`;
    expect(keys.pet(PET)).toEqual({ PK: p, SK: 'META' });
    expect(keys.petIdentification(PET)).toEqual({ PK: p, SK: 'IDENT' });
    expect(keys.passport(PET, 'pp1').SK).toBe('PASSPORT#pp1');
    expect(keys.weightEntry(PET, 'w1').SK).toBe('WEIGHT#w1');
    expect(keys.healthRecord(PET, 'r1').SK).toBe('REC#r1');
    expect(keys.reminderSeries(PET, SERIES).SK).toBe(`RSER#${SERIES}`);
    expect(keys.reminderOccurrence(OCC)).toEqual({ PK: p, SK: `OCC#${SERIES}#000003` });
    expect(keys.petDocumentLink(PET, 'd1').SK).toBe('PDOC#d1');
    expect(keys.petTripLink(PET, '2027-07-20', 't1').SK).toBe('TRIPREF#2027-07-20#t1');
    expect(keys.shareGrant(PET, SUB).SK).toBe(`GRANT#${SUB}`);
  });

  it('[PFR-021] record-document links are written in both directions', () => {
    const [a, b] = keys.recordDocumentLinks(PET, 'r1', 'd1');
    expect(a).toEqual({ PK: `PET#${PET}`, SK: 'LINK#REC#r1#DOC#d1' });
    expect(b).toEqual({ PK: `PET#${PET}`, SK: 'LINK#DOC#d1#REC#r1' });
  });

  it('[PFR-021] import partition and lookup keys', () => {
    expect(keys.import('imp1')).toEqual({ PK: 'IMPORT#imp1', SK: 'META' });
    expect(keys.importFile('imp1', 'f1').SK).toBe('FILE#f1');
    expect(keys.importPageResult('imp1', 'f1', 2).SK).toBe('PAGE#f1#002');
    expect(keys.extractionProposal('imp1', 'g1', 'vaccination', 'p1').SK).toBe(
      'PROP#g1#vaccination#p1',
    );
    expect(keys.calendarFeedLookup('th')).toEqual({ PK: 'ICS#th', SK: 'FEED' });
    expect(keys.shareInvite('th')).toEqual({ PK: 'INVITE#th', SK: 'INVITE' });
  });

  it('[PFR-021] global keys: legal, rules, config, spend, metrics, watermarks, rate, evidence', () => {
    expect(keys.rulesVersion('eu-internal', '2026.1')).toEqual({
      PK: 'RULES#eu-internal',
      SK: 'VER#2026.0001',
    });
    expect(keys.rulesVerificationState('eu-internal', '2026.1').SK).toBe('VERIFYSTATE#2026.0001');
    expect(
      keys.rulesVerification('eu-internal', '2026.1', 'RULE-RAB-1', '2026-11-10T14:00:00Z').SK,
    ).toBe('VERIFY#2026.0001#RULE-RAB-1#2026-11-10T14:00:00Z');
    expect(keys.referenceCase('eu-internal', 'rab-day-21-boundary').SK).toBe(
      'CASE#rab-day-21-boundary',
    );
    expect(keys.referenceCaseRun('eu-internal', '2026.2', '2027-03-01T10:00:00Z').SK).toBe(
      'RUN#2026.0002#2027-03-01T10:00:00Z',
    );
    expect(
      keys.referenceCaseRun(
        'eu-internal',
        '2026.2',
        '2027-03-01T10:00:00Z',
        '01JH8Z3K6Q2W9V7R5T4N3M2P1R',
      ).SK,
    ).toBe('RUN#2026.0002#2027-03-01T10:00:00Z#01JH8Z3K6Q2W9V7R5T4N3M2P1R');
    expect(keys.aiConfig()).toEqual({ PK: 'CONFIG#ai', SK: 'CURRENT' });
    expect(keys.aiConfigHistory('2026-11-28T08:00:00Z', 5)).toEqual({
      PK: 'CONFIG#ai',
      SK: 'HIST#2026-11-28T08:00:00Z#000005',
    });
    expect(keys.appConfig()).toEqual({ PK: 'CONFIG#app', SK: 'CURRENT' });
    expect(keys.aiSpend('2026-11')).toEqual({ PK: 'AISPEND#2026-11', SK: 'TOTAL' });
    expect(keys.metricAggregate('2026-11', 'signups')).toEqual({
      PK: 'METRICS#2026-11',
      SK: 'signups#_',
    });
    expect(keys.metricAggregate('2026-11', 'signups', 'fr').SK).toBe('signups#fr');
    expect(keys.sweepWatermark()).toEqual({ PK: 'SYS#JOBS', SK: 'notification-sweep' });
    expect(keys.jobWatermark('purge')).toEqual({ PK: 'SYS#JOBS', SK: 'purge' });
    expect(keys.rateLimitWindow('signup-ip', '3f9a', 1795334400)).toEqual({
      PK: 'RATE#signup-ip#3f9a',
      SK: 'W#1795334400',
    });
    expect(keys.rateLimitWindow('s', 'h', 5).SK).toBe('W#0000000005');
    expect(keys.deletionEvidence('ps1')).toEqual({ PK: 'DELETION#ps1', SK: 'EVIDENCE' });
  });

  it('[PFR-021] audit table keys follow the day-shard partition and ts#id sort key', () => {
    expect(keys.auditEntry('2026-11-28', 0, '2026-11-28T08:10:00.123Z', 'a1')).toEqual({
      PK: 'AUDIT#2026-11-28#0',
      SK: '2026-11-28T08:10:00.123Z#a1',
    });
    expect(auditIndexKeys.byActor('act1', 'ts', 'a1')).toEqual({
      GSI1PK: 'ACTOR#act1',
      GSI1SK: 'ts#a1',
    });
    expect(auditIndexKeys.byTarget('pet', PET, 'ts', 'a1')).toEqual({
      GSI2PK: `TARGET#pet#${PET}`,
      GSI2SK: 'ts#a1',
    });
  });
});

describe('[PFR-021] secondary index key builders', () => {
  it('[PFR-021] gsi1 owner collection keys', () => {
    const u = `USER#${SUB}`;
    expect(gsi1.pet(SUB, 'active', PET)).toEqual({ GSI1PK: u, GSI1SK: `PET#active#${PET}` });
    expect(gsi1.identificationNumber(SUB, '250 268.1-ab', PET)).toEqual({
      GSI1PK: u,
      GSI1SK: `CHIP#2502681AB#${PET}`,
    });
    expect(gsi1.activeSeries(SUB, PET, SERIES).GSI1SK).toBe(`RSER#${PET}#${SERIES}`);
    expect(gsi1.import(SUB, '2026-11-28T08:00:00Z', 'imp1').GSI1SK).toBe(
      'IMPORT#2026-11-28T08:00:00Z#imp1',
    );
    expect(gsi1.grantReceived(SUB, PET)).toEqual({ GSI1PK: u, GSI1SK: `GRANT#${PET}` });
  });

  it('[PFR-021] gsi1.agenda buckets pending vs history and defaults the time', () => {
    const pending = gsi1.agenda(SUB, 'pending', '2027-04-10', undefined, OCC);
    expect(pending.GSI1SK).toBe(`AGD#P#2027-04-10#--:--#${PET}#${SERIES}#000003`);
    for (const state of ['done', 'skipped', 'cancelled'] as const) {
      expect(gsi1.agenda(SUB, state, '2027-04-10', '09:30', OCC).GSI1SK).toBe(
        `AGD#H#2027-04-10#09:30#${PET}#${SERIES}#000003`,
      );
    }
    expect(() => gsi1.agenda(SUB, 'pending', '2027-04-10', '9:30', OCC)).toThrow(
      'dueTime must be HH:MM',
    );
    expect(() => gsi1.agenda(SUB, 'pending', 'bad', undefined, OCC)).toThrow(KeyFormatError);
  });

  it('[PFR-021] gsi2 lookup and work-queue keys', () => {
    expect(gsi2.email('abc')).toEqual({ GSI2PK: 'EMAIL#abc', GSI2SK: 'PROFILE' });
    expect(gsi2.inactive('2026-11', SUB)).toEqual({ GSI2PK: 'INACTIVE#2026-11', GSI2SK: SUB });
    expect(gsi2.purgeDue('2029-11-28', SUB)).toEqual({
      GSI2PK: 'PURGEDUE#2029-11-28',
      GSI2SK: SUB,
    });
    expect(gsi2.tripMonth('2027-07-20', '2027-07-05T08:00:00Z', SUB, 't1')).toEqual({
      GSI2PK: 'TRIPMONTH#2027-07',
      GSI2SK: `2027-07-05T08:00:00Z#${SUB}#t1`,
    });
    expect(gsi2.feedback('open', '2026-11-28T08:00:00Z', 'rule_error', SUB, 'f1')).toEqual({
      GSI2PK: 'FEEDBACK#open',
      GSI2SK: `2026-11-28T08:00:00Z#rule_error#${SUB}#f1`,
    });
    expect(gsi2.importExpiry('2026-12-21', 'imp1')).toEqual({
      GSI2PK: 'IMPEXP#2026-12-21',
      GSI2SK: 'imp1',
    });
    expect(gsi2.appointmentDue('2026-12-10', SUB, PET, 'r1')).toEqual({
      GSI2PK: 'APPT#2026-12-10',
      GSI2SK: `${SUB}#${PET}#r1`,
    });
    expect(() => gsi2.inactive('2026-11-28', SUB)).toThrow(KeyFormatError);
    expect(() => gsi2.tripMonth('bad', 'x', SUB, 't1')).toThrow(KeyFormatError);
  });

  it('[PFR-021] lsi1 and lsi2 alternative sort keys', () => {
    expect(lsi1.recordByDate('2026-11-28', 'r1')).toEqual({ LSI1SK: 'REC#2026-11-28#r1' });
    expect(lsi1.weightByDate('2026-11-28', 'w1')).toEqual({ LSI1SK: 'WEIGHT#2026-11-28#w1' });
    expect(lsi1.occurrenceByDue('2027-04-10', OCC)).toEqual({
      LSI1SK: `OCC#2027-04-10#${SERIES}#000003`,
    });
    expect(lsi1.occurrenceByDue('2027-04-10T09:30', OCC).LSI1SK).toBe(
      `OCC#2027-04-10T09:30#${SERIES}#000003`,
    );
    expect(lsi1.documentByDate('2026-11-28', 'd1')).toEqual({ LSI1SK: 'DOC#2026-11-28#d1' });
    expect(lsi1.petDocumentByDate('2026-11-28', 'd1')).toEqual({ LSI1SK: 'PDOC#2026-11-28#d1' });
    expect(() => lsi1.petDocumentByDate('28/11/2026', 'd1')).toThrow(KeyFormatError);
    expect(() => lsi1.petDocumentByDate('2026-11-28', 'd#1')).toThrow(KeyFormatError);
    expect(lsi1.contactByName('Clinique Vétérinaire', 'c1')).toEqual({
      LSI1SK: 'CONTACT#clinique veterinaire#c1',
    });
    expect(lsi1.tripByLastDay('2027-07-20', 't1')).toEqual({ LSI1SK: 'TRIP#2027-07-20#t1' });
    expect(lsi1.rulesEffective('2026-12-01', '2026-11-20T10:00:00Z')).toEqual({
      LSI1SK: 'PUB#2026-12-01#2026-11-20T10:00:00Z',
    });
    expect(lsi2.recordByCategory('vaccination', '2026-11-28', 'r1')).toEqual({
      LSI2SK: 'REC#vaccination#2026-11-28#r1',
    });
    expect(() => lsi1.recordByDate('28/11/2026', 'r1')).toThrow(KeyFormatError);
  });
});

describe('[FR-003] [FR-008] [NFR-011] [NFR-014] identity slice key deltas', () => {
  const H = '9b1d0c00e4';

  it('[FR-003] pendingSignUp key is SIGNUP#<emailHmac> / SIGNUP', () => {
    expect(keys.pendingSignUp(H)).toEqual({ PK: `SIGNUP#${H}`, SK: 'SIGNUP' });
    expect(() => keys.pendingSignUp('a#b')).toThrow(KeyFormatError);
    expect(() => keys.pendingSignUp('')).toThrow(KeyFormatError);
  });

  it('[FR-008] unknownSignInLockout key is LOCKOUT#<emailHmac> / LOCKOUT and the known one is unchanged', () => {
    expect(keys.unknownSignInLockout(H)).toEqual({ PK: `LOCKOUT#${H}`, SK: 'LOCKOUT' });
    expect(keys.signInLockout(SUB)).toEqual({ PK: `USER#${SUB}`, SK: 'LOCKOUT' });
    expect(() => keys.unknownSignInLockout('a#b')).toThrow(KeyFormatError);
  });

  it('[FR-003] PendingSignUp is an entity type with a lookup registry entry and 7 day TTL', () => {
    expect(ENTITY_TYPES).toContain('PendingSignUp');
    expect(DATA_REGISTRY.PendingSignUp).toEqual({
      location: 'lookup',
      exported: false,
      purge: 'TTL (7 d), deleted at confirmation',
    });
    expect(TTL_SECONDS.pendingSignUp).toBe(7 * 86_400);
  });

  it('[FR-003] age15 consent records and the email audit target are accepted by the builders', () => {
    const at = '2026-12-20T09:00:00.100Z';
    expect(keys.consentRecord(SUB, 'age15', at).SK).toBe(`CONSENT#age15#${at}`);
    expect(auditIndexKeys.byTarget('email', H, at, 'a1').GSI2PK).toBe(`TARGET#email#${H}`);
  });
});

describe('[FR-055] [FR-056] [NFR-020] keys of 003 (pet photo upload, pet purge bucket)', () => {
  const PHOTO = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
  it('[FR-056] PetPhotoUpload key, prefix, TTL and registry entry', () => {
    expect(ENTITY_TYPES).toContain('PetPhotoUpload');
    expect(SK_PREFIX.photoUpload).toBe('PHOTOUP#');
    expect(keys.petPhotoUpload(PET, PHOTO)).toEqual({ PK: `PET#${PET}`, SK: `PHOTOUP#${PHOTO}` });
    expect(TTL_SECONDS.petPhotoUpload).toBe(86_400);
    expect(DATA_REGISTRY.PetPhotoUpload).toMatchObject({
      location: 'pet-partition',
      exported: false,
    });
    expect(DATA_REGISTRY.PetPhotoUpload.purge).toContain('Query PET#<id>');
    expect(() => keys.petPhotoUpload(PET, 'a#b')).toThrow(KeyFormatError);
  });
  it('[FR-055] GSI2 PETPURGE bucket key', () => {
    expect(gsi2.petPurgePending('2026-12-23T11:00:00Z', PET)).toEqual({
      GSI2PK: 'PETPURGE',
      GSI2SK: `2026-12-23T11:00:00Z#${PET}`,
    });
    expect(() => gsi2.petPurgePending('', PET)).toThrow(KeyFormatError);
  });
  it('[FR-056] Pet registry exports its photo as files/Pet/<petId>/photo.webp', () => {
    const files = DATA_REGISTRY.Pet.files;
    expect(files).toMatchObject({ bucket: 'documents', keyAttribute: 'photoKey' });
    expect(files?.archivePath({ PK: `PET#${PET}`, photoKey: 'photos/x' })).toBe(
      `files/Pet/${PET}/photo.webp`,
    );
  });
});

describe('[FR-094] [FR-100] [FR-101] [FR-085] 004 key deltas', () => {
  it('[FR-094] S001 round trip and every lead segment parses back', () => {
    expect(leadSeg('SNOOZE')).toBe('S001');
    expect(parseLeadSeg('S001')).toBe('SNOOZE');
    for (const lead of [0, 1, 3, 7, 14, 30, 60, 'F1', 'F7', 'SNOOZE'] as const) {
      expect(parseLeadSeg(leadSeg(lead))).toBe(lead);
    }
  });

  it('[FR-094] parseLeadSeg rejects unknown segments', () => {
    for (const bad of ['', 'L002', 'L7', 'X001', 'S002', 'F002', 'L007#email']) {
      expect(() => parseLeadSeg(bad), bad).toThrow(KeyFormatError);
    }
  });

  it('[FR-101] entry keys carry no channel segment', () => {
    expect(keys.notificationEntry(SUB, OCC, 0).SK).toBe(`NE#${PET}#${SERIES}#000003#L000`);
    expect(keys.digestEntry(SUB, '2026-11-30').SK).toBe('NE#DIGEST#2026-11-30');
  });

  it('[FR-085] calendar filter key and registry entry', () => {
    expect(keys.calendarFilter(SUB)).toEqual({ PK: `USER#${SUB}`, SK: 'CALFILTER' });
    expect(ENTITY_TYPES).toContain('CalendarFilter');
    expect(DATA_REGISTRY.CalendarFilter).toMatchObject({
      location: 'user-partition',
      exported: true,
    });
  });

  it('[FR-101] pending entries expire 30 days after their send instant', () => {
    expect(TTL_SECONDS.pendingEntry).toBe(30 * 86_400);
  });

  it('[FR-100] notificationIdAt is a deterministic, time-ordered Id26', () => {
    const at = '2026-11-24T08:00:41.000Z';
    const id = notificationIdAt(at, 'NE#a#b#000001#L007#2026-11-24T08:00');
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(notificationIdAt(at, 'NE#a#b#000001#L007#2026-11-24T08:00')).toBe(id);
    expect(notificationIdAt(at, 'other')).not.toBe(id);
    expect(notificationIdAt(at, 'other').slice(0, 10)).toBe(id.slice(0, 10));
    const later = notificationIdAt('2026-11-24T08:00:41.001Z', 'x');
    const earlier = notificationIdAt('2026-11-24T08:00:41.000Z', 'x');
    expect(later > earlier).toBe(true);
    expect(
      notificationIdAt('2027-01-01T00:00:00Z', 'a') > notificationIdAt('2026-12-31T23:59:59Z', 'z'),
    ).toBe(true);
  });

  it('[FR-100] the hash part is the first 80 bits of SHA-256 in Crockford base32', () => {
    const key = 'export#01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
    const digest = createHash('sha256').update(key, 'utf8').digest();
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    let bits = '';
    for (const b of digest.subarray(0, 10)) bits += b.toString(2).padStart(8, '0');
    let expected = '';
    for (let i = 0; i < 80; i += 5) expected += alphabet[parseInt(bits.slice(i, i + 5), 2)];
    expect(notificationIdAt('2026-11-24T08:00:00Z', key).slice(10)).toBe(expected);
    // multi-block input (> 55 bytes) and non-ASCII
    const long = `é${'x'.repeat(200)}`;
    const d2 = createHash('sha256').update(long, 'utf8').digest();
    let b2 = '';
    for (const b of d2.subarray(0, 10)) b2 += b.toString(2).padStart(8, '0');
    let e2 = '';
    for (let i = 0; i < 80; i += 5) e2 += alphabet[parseInt(b2.slice(i, i + 5), 2)];
    expect(notificationIdAt('2026-11-24T08:00:00Z', long).slice(10)).toBe(e2);
  });

  it('[FR-100] notificationIdAt rejects an invalid instant or an empty key', () => {
    expect(() => notificationIdAt('not a date', 'k')).toThrow(KeyFormatError);
    expect(() => notificationIdAt('2026-11-24T08:00:00Z', '')).toThrow(KeyFormatError);
  });
});

describe('[FR-062] [FR-080] [FR-078] 005 key deltas (data-model v1.8)', () => {
  it('[FR-080] categories are the five record categories, in chip order', () => {
    expect([...HEALTH_RECORD_CATEGORIES]).toEqual([
      'vaccination',
      'antiparasitic',
      'medication',
      'visit',
      'condition',
    ]);
  });
  it('[FR-080] every category builds an LSI2 key', () => {
    for (const c of HEALTH_RECORD_CATEGORIES)
      expect(lsi2.recordByCategory(c, '2026-11-28', 'r1').LSI2SK).toBe(`REC#${c}#2026-11-28#r1`);
  });
  it('[FR-073] series kinds include the record-managed dose and appointment', () => {
    expect([...SERIES_KIND_VALUES]).toEqual(['reminder', 'dose', 'appointment']);
  });
  it('[FR-062] id scopes gain record and dose and stay distinct', () => {
    expect(ID_SCOPES.record).toBe('record');
    expect(ID_SCOPES.dose).toBe('dose');
    expect(new Set(Object.values(ID_SCOPES)).size).toBe(Object.values(ID_SCOPES).length);
  });
  it('[FR-077] gsi2.appointmentDue still builds a key (deprecated, unused)', () => {
    expect(gsi2.appointmentDue('2026-12-01', SUB, PET, 'r1').GSI2PK).toBe('APPT#2026-12-01');
  });
});

describe('[FR-114] documents bucket keys (006)', () => {
  const sub = '5f0c1b2a-3d4e-4f60-8a9b-0c1d2e3f4a5b';
  const docId = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';

  it('[FR-114] builds staging and vault keys', () => {
    expect(documentS3Keys.staging(sub, docId)).toBe(`uploads/${sub}/docs/${docId}`);
    expect(documentS3Keys.original(sub, docId)).toBe(`vault/${sub}/${docId}/original`);
    expect(documentS3Keys.page(sub, docId, 2)).toBe(`vault/${sub}/${docId}/pages/2.webp`);
    expect(documentS3Keys.thumb(sub, docId)).toBe(`vault/${sub}/${docId}/thumb.webp`);
    expect(documentS3Keys.vaultPrefix(sub, docId)).toBe(`vault/${sub}/${docId}/`);
    expect(documentS3Keys.accountVaultPrefix(sub)).toBe(`vault/${sub}/`);
  });
  it('[FR-114] refuses bad segments and page numbers', () => {
    expect(() => documentS3Keys.staging('../x', docId)).toThrow();
    expect(() => documentS3Keys.staging(sub, 'abc/def')).toThrow();
    expect(() => documentS3Keys.page(sub, docId, 0)).toThrow();
  });
  it('[FR-114] parses only exact staging keys', () => {
    expect(parseDocumentStagingKey(`uploads/${sub}/docs/${docId}`)).toEqual({ sub, docId });
    expect(parseDocumentStagingKey(`uploads/${sub}/docs/${docId}/x`)).toBeUndefined();
    expect(parseDocumentStagingKey(`uploads/${sub}/photos/${docId}`)).toBeUndefined();
    expect(parseDocumentStagingKey(`uploads/${sub}/imports/${docId}`)).toBeUndefined();
    expect(parseDocumentStagingKey(`vault/${sub}/${docId}/original`)).toBeUndefined();
    expect(parseDocumentStagingKey(`uploads/nope/docs/${docId}`)).toBeUndefined();
    expect(parseDocumentStagingKey(`uploads/${sub}/docs/lower`)).toBeUndefined();
  });
  it('[FR-115] sort date is the document date, else the local creation date', () => {
    expect(documentSortDate('2026-03-14', '2026-12-26')).toBe('2026-03-14');
    expect(documentSortDate(undefined, '2026-12-26')).toBe('2026-12-26');
  });
  it('[FR-114] ID scopes and the export files descriptor', () => {
    expect(ID_SCOPES.document).toBe('document');
    expect(ID_SCOPES.contact).toBe('contact');
    const files = DATA_REGISTRY.Document.files;
    expect(files?.bucket).toBe('documents');
    expect(files?.keyAttribute).toBe('s3Key');
    expect(
      files?.archivePath({ SK: `DOC#${docId}`, title: 'Carnet "Rex"/1', mime: 'application/pdf' }),
    ).toBe(`files/Document/${docId}/Carnet Rex1.pdf`);
  });
});

describe('[FR-123] [FR-134] 007 import keys, TTL and registry', () => {
  const importId = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
  const fileId = '01JH8Z3K6Q2W9V7R5T4N3M2P1B';
  it('[FR-126] reminder proposal key sorts after PROP# and uses the import partition', () => {
    expect(keys.reminderProposal(importId, 'rp1')).toEqual({
      PK: `IMPORT#${importId}`,
      SK: 'RPROP#rp1',
    });
    expect(SK_PREFIX.reminderProposal).toBe('RPROP#');
    const order = [
      keys.importFile(importId, 'f1').SK,
      keys.import(importId).SK,
      keys.importPageResult(importId, 'f1', 1).SK,
      keys.extractionProposal(importId, 'g1', 'vaccination', 'p1').SK,
      keys.reminderProposal(importId, 'r1').SK,
    ];
    expect([...order].sort()).toEqual(order);
    expect(() => keys.reminderProposal(importId, 'a#b')).toThrow(KeyFormatError);
  });
  it('[FR-126] S3 key families of an import', () => {
    expect(s3Keys.importStaging(SUB, importId, fileId)).toBe(
      `uploads/${SUB}/imports/${importId}/${fileId}`,
    );
    expect(s3Keys.importOriginal(SUB, importId, fileId)).toBe(
      `imports/${SUB}/${importId}/${fileId}/original`,
    );
    expect(s3Keys.importPage(SUB, importId, fileId, 2)).toBe(
      `imports/${SUB}/${importId}/${fileId}/pages/2.webp`,
    );
    expect(s3Keys.importFilePrefix(SUB, importId, fileId)).toBe(
      `imports/${SUB}/${importId}/${fileId}/`,
    );
    expect(s3Keys.importPrefix(SUB, importId)).toBe(`imports/${SUB}/${importId}/`);
    expect(s3Keys.accountImportsPrefix(SUB)).toBe(`imports/${SUB}/`);
    expect(s3Keys.accountImportStagingPrefix(SUB)).toBe(`uploads/${SUB}/imports/`);
    expect(() => s3Keys.importPage(SUB, importId, fileId, 0)).toThrow(KeyFormatError);
    expect(() => s3Keys.importStaging('../x', importId, fileId)).toThrow(KeyFormatError);
    expect(() => s3Keys.importStaging(SUB, 'lower', fileId)).toThrow(KeyFormatError);
  });
  it('[NFR-012] parses only exact import staging keys', () => {
    expect(parseImportStagingKey(`uploads/${SUB}/imports/${importId}/${fileId}`)).toEqual({
      sub: SUB,
      importId,
      fileId,
    });
    expect(parseImportStagingKey(`uploads/${SUB}/imports/${importId}/${fileId}/x`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/${SUB}/imports/${importId}`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/${SUB}/docs/${importId}/${fileId}`)).toBeUndefined();
    expect(parseImportStagingKey(`imports/${SUB}/${importId}/${fileId}/original`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/nope/imports/${importId}/${fileId}`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/${SUB}/imports/${importId}/lower`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/${SUB}/imports/lower/${fileId}`)).toBeUndefined();
    expect(parseImportStagingKey(`uploads/${SUB}/imports/${importId}/${fileId}/`)).toBeUndefined();
  });
  it('[FR-134] import TTLs and id scopes', () => {
    expect(ttl.importDraft).toBe(86_400);
    expect(ttl.confirmedImportChildren).toBe(30 * 86_400);
    expect(TTL_SECONDS.unconfirmedImport).toBe(30 * 86_400);
    expect(ID_SCOPES.import).toBe('import');
    expect(ID_SCOPES.importFile).toBe('import-file');
  });
  it('[FR-020] ReminderProposal is not exported; Import exports a metadata projection only', () => {
    expect(ENTITY_TYPES).toContain('ReminderProposal');
    expect(DATA_REGISTRY.ReminderProposal).toEqual({
      location: 'import-partition',
      exported: false,
      purge: 'Query IMPORT#<id>',
    });
    const imp = DATA_REGISTRY.Import;
    expect(imp.exported).toBe(true);
    expect(imp.purge).toContain('imports/<sub>/');
    expect(imp.projection).toEqual(
      expect.arrayContaining(['importId', 'status', 'keepOriginals', 'processor', 'modelId']),
    );
    for (const hidden of ['groups', 'files', 'label', 'workerRequestId']) {
      expect(imp.projection).not.toContain(hidden);
    }
    for (const t of ['ImportFile', 'ImportPageResult', 'ExtractionProposal'] as const) {
      expect(DATA_REGISTRY[t].exported).toBe(false);
    }
  });
});

describe('[FR-196] [FR-198] [FR-212] 008 keys', () => {
  it('[FR-198] aiConfigHistory sorts by time then version and cannot collide in a millisecond', () => {
    const a = keys.aiConfigHistory('2026-12-28T10:00:00.000Z', 5);
    const b = keys.aiConfigHistory('2026-12-28T10:00:00.000Z', 6);
    expect(a).toEqual({ PK: 'CONFIG#ai', SK: 'HIST#2026-12-28T10:00:00.000Z#000005' });
    expect(a.SK < b.SK).toBe(true);
    expect(
      keys.aiConfigHistory('2026-12-28T10:00:00.000Z', 1000000 - 1).SK.endsWith('#999999'),
    ).toBe(true);
    expect(() => keys.aiConfigHistory('2026-12-28T10:00:00.000Z', -1)).toThrow();
    expect(a.SK > 'CURRENT').toBe(true);
  });
  it('[FR-198] ttl.aiConfigHistory is 1 year; feedbackAfterResolution is reused (365 d)', () => {
    expect(ttl.aiConfigHistory).toBe(365 * 86_400);
    expect(ttl.feedbackAfterResolution).toBe(365 * 86_400);
  });
});

describe('[FR-211] feedback id scope', () => {
  it('[FR-211] ID_SCOPES carries the feedback scope', () => {
    expect(ID_SCOPES.feedback).toBe('feedback');
  });
});

describe('[FR-200] [FR-205] 009 rules keys', () => {
  it('[FR-200] rulesCatalog sorts as RULES#<pack>/CATALOG and VER# does not match VERIFY#', () => {
    expect(keys.rulesCatalog('eu-internal')).toEqual({ PK: 'RULES#eu-internal', SK: 'CATALOG' });
    expect('VERIFY#2026.0001#RULE-RAB-1#x'.startsWith('VER#')).toBe(false);
    expect(keys.rulesVersion('eu-internal', '2027.2').SK.startsWith('VER#')).toBe(true);
  });
  it('[FR-205] RulesCatalog is a global, never exported or purged entity', () => {
    expect(ENTITY_TYPES).toContain('RulesCatalog');
    expect(DATA_REGISTRY.RulesCatalog).toEqual({
      location: 'global',
      exported: false,
      purge: 'none',
    });
  });
  it('[FR-205] RulesVersion, RulesVerification and ReferenceCaseRun are global, never exported or purged', () => {
    for (const t of ['RulesVersion', 'RulesVerification', 'ReferenceCaseRun'] as const) {
      expect(ENTITY_TYPES).toContain(t);
      expect(DATA_REGISTRY[t].location).toBe('global');
      expect(DATA_REGISTRY[t].exported).toBe(false);
      expect(DATA_REGISTRY[t].purge.startsWith('none')).toBe(true);
    }
    expect(DATA_REGISTRY.RulesVerification.purge).toBe('none (staff identifier, audit-grade)');
  });
});

describe('[FR-206] [NFR-020] 011 keys', () => {
  it('[FR-206] metric, stock and collection keys', () => {
    expect(keys.metric('2027-02', 'importsReady')).toEqual({
      PK: 'METRICS#2027-02',
      SK: 'importsReady#_',
    });
    expect(keys.metric('2027-02', 'importSeconds', 'le90').SK).toBe('importSeconds#le90');
    expect(keys.metricStock('pets', 'dog')).toEqual({ PK: 'METRICS#ALL', SK: 'pets#dog' });
    expect(keys.metricsCollection()).toEqual({ PK: 'METRICS#META', SK: 'COLLECTION' });
    expect(() => keys.metric('2027-2', 'x')).toThrow();
    expect(() => keys.metric('2027-02', 'a#b')).toThrow();
  });
  it('[NFR-020] DOCDELETE key and TTL', () => {
    expect(gsi2.docDelete('2027-02-01T10:00:00Z', 'sub1', 'DOC1')).toEqual({
      GSI2PK: 'DOCDELETE',
      GSI2SK: '2027-02-01T10:00:00Z#sub1#DOC1',
    });
    expect(TTL_SECONDS.notificationDocumentRejected).toBe(30 * 86_400);
  });
});
