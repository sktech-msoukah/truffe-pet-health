// Test fixture (not a test file) of the 009 depth suites T038 [US-051] [US-055] [US-068] [US-069] [FR-152] [FR-157] [FR-169]
// [FR-170] [FR-201] [FR-202] [FR-203] [FR-204] [FR-205] [NFR-004]. It builds on the 007 scenario world
// (`imports/scenarios/world.ts`): ONE in-memory table (the real expression evaluator) behind the mocked DocumentClient and the
// injected clock. On top of it:
//   - the REAL handlers `api-rules`, `api-records`, `api-pets` and `api-reminders` (dashboard, notifications), driven through
//     the platform chain (session guard, staff guard with a fake Cognito, rate limit, router);
//   - published versions and drafts seeded straight into the table (as a deploy or an earlier publication left them);
//   - the owner's pet "Rex" of the US-051 Background (born 2025-10-01, chip implanted 2026-01-10), records created through
//     the 005 route, the chip written through the 003 route.
// Nothing here talks to AWS.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- untyped response bodies and in-memory table rows of the scenario helpers */
import { ListUsersInGroupCommand } from '@aws-sdk/client-cognito-identity-provider';
import { type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { type S3Client } from '@aws-sdk/client-s3';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { handler as petsHandler } from '../pets/handler.ts';
import { handler as recordsHandler } from '../records/handler.ts';
import { handler as remindersHandler } from '../reminders/handler.ts';
import { resetRulesCaches } from '../rules/catalog.ts';
import { setRulesClock } from '../rules/common.ts';
import { handler as rulesHandler } from '../rules/handler.ts';
import { setVerifySleep } from '../rules/verify.ts';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import { SEED, catalogItem, makeVersion, type StoredVersion } from '../rules/test-helpers.ts';
import * as W from '../imports/scenarios/world.ts';
import * as D from './depth-world.ts';
import { installRulesTransactions } from './rules-table.ts';

export { SEED, makeVersion };
export type { StoredVersion };

/** Owner of Rex and a second owner (the cross-account checks). */
export const OWNER = W.SUB;
export const INTRUDER = W.OTHER_SUB;
export const PET = W.PET;
export const PET2 = W.PET2;

/** Staff: one rules editor, one admin without other group, one support (404 on every rules route), one plain user. */
export const EDITOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const EDITOR_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const ADMIN = D.STAFF_B;
export const SUPPORT = D.STAFF_A;
/** Never shown to an owner, a visitor or a log. */
export const EDITOR_NAME = 'Thomas Editor-Secret';

export const CHIP = '250268500123456';
export const IMG_NONE = undefined;

type Handler = (event: never, context: never) => Promise<unknown>;

export interface Reply {
  statusCode: number;
  headers: Record<string, any>;
  body: any;
  raw: string;
}

export interface CallOptions {
  sub?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** Groups carried by the token (default: the live groups of the staff account, none for an owner). */
  claimGroups?: string[];
}

const toReply = (res: ReturnType<typeof asStructured>): Reply => {
  const raw = typeof res.body === 'string' ? res.body : '';
  return {
    statusCode: Number(res.statusCode),
    headers: (res.headers ?? {}) as Record<string, any>,
    body: raw === '' ? undefined : JSON.parse(raw),
    raw,
  };
};

async function viaHandler(
  handler: Handler,
  method: string,
  path: string,
  opts: CallOptions,
): Promise<Reply> {
  const sub = opts.sub ?? OWNER;
  const groups = opts.claimGroups ?? D.groupsOf[sub] ?? [];
  return toReply(
    asStructured(
      await handler(
        jwtEvent({
          method,
          path,
          headers: opts.headers ?? {},
          claims: accessClaims({ sub, 'cognito:groups': `[${groups.join(' ')}]` }),
          ...(opts.query !== undefined && { queryStringParameters: opts.query }),
          ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
        }) as never,
        lambdaContext() as never,
      ),
    ),
  );
}

export const rules = (method: string, path: string, opts: CallOptions = {}): Promise<Reply> =>
  viaHandler(rulesHandler, method, path, { sub: EDITOR, ...opts });
export const records = (method: string, path: string, opts: CallOptions = {}): Promise<Reply> =>
  viaHandler(recordsHandler, method, path, opts);
export const pets = (method: string, path: string, opts: CallOptions = {}): Promise<Reply> =>
  viaHandler(petsHandler, method, path, opts);
export const reminders = (method: string, path: string, opts: CallOptions = {}): Promise<Reply> =>
  viaHandler(remindersHandler, method, path, opts);

/** `GET /v1/public/rules` with no authorizer block. */
export async function publicRules(query?: Record<string, string>): Promise<Reply> {
  return toReply(
    asStructured(
      await (rulesHandler as Handler)(
        publicEvent({
          method: 'GET',
          path: '/v1/public/rules',
          headers: {},
          ...(query !== undefined && { queryStringParameters: query }),
        }) as never,
        lambdaContext() as never,
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

export type RulesWorld = W.World;

/**
 * Fresh table, injected clock (2026-12-26 09:00 UTC), the owner profile and Rex, the fake Cognito with the staff accounts, the
 * rules caches and clock. Call in `beforeEach`; `disposeRulesWorld` in `afterEach`.
 */
export function createRulesWorld(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  s3: AwsClientStub<S3Client>,
): RulesWorld {
  const world = W.createWorld(ddb, s3);
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  delete process.env.RULES_PACK_ID;
  process.env.RULES_EDITOR_GROUP = 'rules-editor';
  installRulesTransactions(world.table);
  W.seedBasics(world);
  W.seedPet(world, PET, { birthDate: '2025-10-01' });
  D.installStaff();
  D.groupsOf[EDITOR] = ['rules-editor'];
  D.groupsOf[EDITOR_2] = ['rules-editor'];
  clearStaffCache();
  resetCursorKeyCache();
  resetRulesCaches();
  setRulesClock(() => world.clock.now);
  setVerifySleep(() => Promise.resolve());
  // The staff accounts have a profile (display name, zone) like a real back office account.
  for (const [sub, name] of [
    [EDITOR, EDITOR_NAME],
    [EDITOR_2, 'Second Editor'],
    [ADMIN, 'Admin Person'],
  ] as const) {
    world.table.put({
      PK: `USER#${sub}`,
      SK: 'PROFILE',
      timeZone: 'Europe/Paris',
      language: 'en',
      displayName: name,
    });
  }
  return world;
}

export function disposeRulesWorld(): void {
  setRulesClock(undefined);
  setVerifySleep(undefined);
  resetRulesCaches();
  W.disposeWorld();
}

// ---------------------------------------------------------------------------
// Seeds: published versions, drafts, pets, records
// ---------------------------------------------------------------------------

/** The seed with `lastVerified` on every rule, as a published version needs (gate 3 of the publication). */
export function verifiedContent(
  date: string,
  over: Partial<Record<string, string>> = {},
): Record<string, unknown> {
  const content = structuredClone(SEED) as any;
  for (const [code, rule] of Object.entries<any>(content.rules as Record<string, unknown>)) {
    rule.lastVerified = { date: over[code] ?? date, source: 'EUR-Lex 2026/133' };
  }
  return content;
}

/** Writes published versions and the catalogue (as an earlier publication or the deploy baseline left them). */
export function seedPublished(
  world: RulesWorld,
  versions: StoredVersion[],
  extra: Record<string, unknown> = {},
): void {
  world.table.put(catalogItem(versions, extra));
  for (const v of versions) world.table.put(v.item);
  resetRulesCaches();
}

/** The baseline of the US-051 Gherkin: `2026.1` effective 2026-04-22, every rule verified 2026-10-01. */
export const baseline = (
  verified = '2026-10-01',
  over: Record<string, string> = {},
): StoredVersion => makeVersion('2026.1', '2026-04-22', verifiedContent(verified, over));

/** Pet META attributes for another pet of the owner (the dashboard). */
export function seedExtraPet(
  world: RulesWorld,
  petId: string,
  over: Record<string, unknown> = {},
): void {
  W.seedPet(world, petId, { birthDate: '2025-10-01', name: `Pet ${petId.slice(-3)}`, ...over });
}

/** The chip of Rex through the 003 route (the same code a user hits). */
export async function putChip(
  petId: string,
  date: string | null,
  version?: number,
  sub = OWNER,
): Promise<Reply> {
  return pets('PUT', `/v1/pets/${petId}/identification`, {
    sub,
    body: { type: 'microchip', number: CHIP, ...(date !== null && { date }) },
    ...(version !== undefined && { headers: W.ifMatch(version) }),
  });
}

/** A rabies vaccination through the 005 route (201). */
export async function addRabies(
  petId: string,
  date: string,
  extra: Record<string, unknown> = {},
  sub = OWNER,
): Promise<string> {
  const res = await records('POST', `/v1/pets/${petId}/records`, {
    sub,
    headers: W.idem(),
    body: { category: 'vaccination', date, valences: ['rabies'], ...extra },
  });
  if (res.statusCode !== 201 && res.statusCode !== 200) {
    throw new Error(`rabies record failed: ${String(res.statusCode)} ${res.raw}`);
  }
  return res.body.recordId as string;
}

/** `GET /v1/pets/{petId}/rabies-status?date=` of `api-records`. */
export const rabiesStatus = (petId: string, date?: string, sub = OWNER): Promise<Reply> =>
  records('GET', `/v1/pets/${petId}/rabies-status`, {
    sub,
    ...(date !== undefined && { query: { date } }),
  });

/** Audit entries of the shared table with `action`. */
export const audits = (world: RulesWorld, action?: string): Record<string, any>[] =>
  D.auditEntries(world, action);

export const { ifMatch, idem } = W;

/** The members of the Cognito group `rules-editor` as `ListUsersInGroup` answers them (emails included, never kept). */
export function setGroupMembers(subs: string[]): void {
  D.cognito.on(ListUsersInGroupCommand).callsFake(() => ({
    Users: subs.map((sub) => ({
      Username: `user-${sub}`,
      Attributes: [
        { Name: 'sub', Value: sub },
        { Name: 'email', Value: `${sub.slice(0, 4)}@staff.example.org` },
      ],
    })),
  }));
}

/** A snapshot of the whole table (rows, in insertion order), to prove that a refused call wrote nothing. */
export const snapshot = (world: RulesWorld): string =>
  JSON.stringify([...world.table.rows.entries()]);

/** The mutating commands sent since `from` in the command log. */
export const writesSince = (world: RulesWorld, from: number): W.Cmd[] =>
  world.log
    .slice(from)
    .filter((c) => ['Put', 'Update', 'Delete', 'Transact', 'BatchWrite'].includes(c.kind));
