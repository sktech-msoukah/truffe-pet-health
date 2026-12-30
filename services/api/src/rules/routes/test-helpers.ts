// Fixtures of the rules route tests (not a test file): the staff Cognito mock, the router environment (clock 2026-12-26
// 10:00 Paris, session guard, rate-limit deps), content with last-verified dates, a stored draft and a request helper that
// goes through the real router and platform middleware chain (public and staff callers).
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { mockClient } from 'aws-sdk-client-mock';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { canonicalJson, type RuleCode } from '@truffe-pet-health/shared/rules/version';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { clearStaffCache } from '../../platform/middleware/staff-guard.ts';
import {
  NOW,
  SUB,
  setupRouterTest,
  teardownRouterTest,
} from '../../imports/routes/test-helpers.ts';
import { resetRulesCaches } from '../catalog.ts';
import { setRulesClock } from '../common.ts';
import { SEED, makeVersion, type StoredVersion } from '../test-helpers.ts';

export { NOW, SUB };
export { SEED, addVersions, installDb, makeVersion, newDb, type FakeDb } from '../test-helpers.ts';

/** Strings that must never reach a public or owner payload or a log line. */
export const SECRET_NAME = 'Editor Secret Name';
export const SECRET_SUB = 'staff-sub-secret';

export const world = { groups: ['rules-editor'] as string[] };
const cognito = mockClient(CognitoIdentityProviderClient);

export const setupRulesTest = (groups: string[] = ['rules-editor']): void => {
  setupRouterTest();
  world.groups = groups;
  resetRulesCaches();
  setRulesClock(() => NOW);
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.APP_ENV = 'dev';
  clearStaffCache();
  cognito.reset();
  cognito.on(AdminGetUserCommand).resolves({
    Username: SUB,
    Enabled: true,
    UserMFASettingList: ['SOFTWARE_TOKEN_MFA'],
  });
  cognito
    .on(AdminListGroupsForUserCommand)
    .callsFake(() => ({ Groups: world.groups.map((g) => ({ GroupName: g })) }));
};

export const teardownRulesTest = (): void => {
  setRulesClock(undefined);
  resetRulesCaches();
  teardownRouterTest();
};

type Handler = (event: never, context: never) => Promise<unknown>;

export interface CallOptions {
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** Token groups of the caller (default: the live groups of `world`). */
  claimGroups?: string[];
}

/** A signed-in staff call as `SUB`. */
export const makeRulesCall =
  (handler: Handler) =>
  (
    method: string,
    path: string,
    opts: CallOptions = {},
  ): Promise<ReturnType<typeof asStructured>> =>
    handler(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        claims: accessClaims({
          'cognito:groups': `[${(opts.claimGroups ?? world.groups).join(' ')}]`,
        }),
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
      }) as never,
      lambdaContext() as never,
    ).then(asStructured);

/** An anonymous call (no authorizer block). */
export const makePublicCall =
  (handler: Handler) =>
  (path: string, query?: Record<string, string>): Promise<ReturnType<typeof asStructured>> =>
    handler(
      publicEvent({
        method: 'GET',
        path,
        headers: {},
        ...(query !== undefined && { queryStringParameters: query }),
      }) as never,
      lambdaContext() as never,
    ).then(asStructured);

type Rules = Record<string, Record<string, unknown>>;

/** The seed with `lastVerified` per rule (`dates`, default `base` for every rule) and an editor name and sub. */
export function contentVerified(
  base: string | null,
  dates: Partial<Record<RuleCode, string | null>> = {},
): Record<string, unknown> {
  const content = structuredClone(SEED);
  const rules = content.rules as Rules;
  for (const [code, rule] of Object.entries(rules)) {
    const date = code in dates ? dates[code as RuleCode] : base;
    if (date === null || date === undefined) delete rule.lastVerified;
    else
      rule.lastVerified = { date, source: 'EUR-Lex 2026/133', by: SECRET_SUB, byName: SECRET_NAME };
  }
  return content;
}

/** A stored draft (`VER#` item) with its catalogue `draft` pointer. */
export function makeDraft(
  versionId: string,
  content: Record<string, unknown> = SEED,
  over: Record<string, unknown> = {},
): { item: Record<string, unknown>; pointer: Record<string, unknown> } {
  const [year, n] = versionId.split('.') as [string, string];
  const sortKey = `${year}.${n.padStart(4, '0')}`;
  const body = { ...content, effectiveFrom: '2027-01-01' };
  return {
    item: {
      PK: 'RULES#eu-internal',
      SK: `VER#${sortKey}`,
      entityType: 'RulesVersion',
      versionId,
      status: 'draft',
      basedOn: '2026.1',
      effectiveFrom: '2027-01-01',
      engineMajor: 1,
      contentGz: gzipSync(Buffer.from(JSON.stringify(body))),
      contentSha256: createHash('sha256').update(canonicalJson(body)).digest('hex'),
      createdAt: '2026-12-20T10:00:00.000Z',
      createdBy: SECRET_SUB,
      updatedAt: '2026-12-22T15:00:00.000Z',
      updatedBy: SECRET_SUB,
      updatedByName: 'Thomas',
      version: 4,
      ...over,
    },
    pointer: {
      versionId,
      sortKey,
      basedOn: '2026.1',
      createdAt: '2026-12-20T10:00:00.000Z',
      createdBy: SECRET_SUB,
    },
  };
}

export type { StoredVersion };
export { makeVersion as makePublished };
