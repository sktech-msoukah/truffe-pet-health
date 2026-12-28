// Fixtures of the feedback tests (not a test file): ids, stored reports, the table behind the mocked DocumentClient (the
// import test helpers plus the GSI2 inbox query), the Cognito staff mock, the SSM cursor key and a request helper that goes
// through the real router and platform middleware chain.
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { QueryCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient, type AwsClientStub } from 'aws-sdk-client-mock';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { setFeedbackClock } from './common.ts';
import {
  FILE1,
  IMPORT,
  NOW,
  PROP1,
  SUB,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from '../imports/routes/test-helpers.ts';

export { FILE1, IMPORT, NOW, PROP1, SUB, serve };
export {
  fileItem,
  metaItem,
  profile,
  proposalItem,
  idemKey,
  KEY,
  ifMatch,
} from '../imports/routes/test-helpers.ts';

/** The reporter of the stored reports (a user, not the staff caller). */
export const REPORTER = '0b5e1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
export const FB = '01JH8Z3K6Q2W9V7R5T4N3M2P1F';
export const FB2 = '01JH8Z3K6Q2W9V7R5T4N3M2P1G';
export const FB3 = '01JH8Z3K6Q2W9V7R5T4N3M2P1H';
export const CREATED = '2026-12-20T08:00:00.000Z';

export const GSI2 = 'GSI2';
export const gsi2Of = (
  status: 'open' | 'resolved',
  createdAt: string,
  category: string,
  sub: string,
  id: string,
): { GSI2PK: string; GSI2SK: string } => ({
  GSI2PK: `FEEDBACK#${status}`,
  GSI2SK: `${createdAt}#${category}#${sub}#${id}`,
});

/** A stored general report of REPORTER (open, version 1). */
export const feedbackItem = (over: Record<string, unknown> = {}): PlainItem => {
  const text = (value: unknown, fallback: string): string =>
    typeof value === 'string' ? value : fallback;
  const id = text(over.__id, FB);
  const category = text(over.category, 'idea');
  const createdAt = text(over.createdAt, CREATED);
  const sub = text(over.__sub, REPORTER);
  const status = (over.status ?? 'open') as 'open' | 'resolved';
  const rest = { ...over };
  delete rest.__id;
  delete rest.__sub;
  return {
    PK: `USER#${sub}`,
    SK: `FEEDBACK#${id}`,
    ...gsi2Of(status, createdAt, category, sub, id),
    entityType: 'Feedback',
    category,
    text: 'Pouvoir exporter le calendrier',
    status,
    createdAt,
    requestHash: 'h',
    version: 1,
    ...rest,
  };
};

export const PAGE_REF = {
  importId: IMPORT,
  proposalId: PROP1,
  field: 'product',
  fileId: FILE1,
  page: 2,
  source: 'upload',
};

/** A stored extraction report with a page permission valid until `until`. */
export const reportItem = (over: Record<string, unknown> = {}): PlainItem =>
  feedbackItem({
    category: 'extraction_problem',
    text: 'Le numero de lot est A123B',
    importRef: PAGE_REF,
    pagePermissionUntil: '2027-01-19T08:00:00.000Z',
    ...over,
  });

/** Serves the table (import helpers) and the GSI2 inbox query with the real ordering and `LastEvaluatedKey` rules. */
export const serveFeedback = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  items: readonly PlainItem[],
): Map<string, PlainItem> => {
  const store = serve(ddb, items);
  ddb
    .on(QueryCommand, { IndexName: GSI2 })
    .callsFake(
      (input: {
        ExpressionAttributeValues: Record<string, string>;
        Limit?: number;
        ExclusiveStartKey?: { GSI2SK: string };
      }) => {
        const pk = input.ExpressionAttributeValues[':pk'];
        const rows = [...store.values()]
          .filter((i) => i.GSI2PK === pk)
          .sort((a, b) => String(b.GSI2SK).localeCompare(String(a.GSI2SK)));
        const from =
          input.ExclusiveStartKey === undefined
            ? 0
            : rows.findIndex((r) => r.GSI2SK === input.ExclusiveStartKey?.GSI2SK) + 1;
        const limit = input.Limit ?? 1000;
        const slice = rows.slice(from, from + limit).map((r) => ({
          PK: r.PK,
          SK: r.SK,
          GSI2PK: r.GSI2PK,
          GSI2SK: r.GSI2SK,
        }));
        const last = slice.at(-1);
        return {
          Items: slice,
          ...(slice.length === limit && last !== undefined && { LastEvaluatedKey: last }),
        };
      },
    );
  return store;
};

export const world = { groups: ['support'] as string[] };

const cognito = mockClient(CognitoIdentityProviderClient);
const ssm = mockClient(SSMClient);

/** Standard environment of a feedback test: import router setup + staff Cognito, SSM cursor key, audit table, clock. */
export const setupFeedbackTest = (groups: string[] = ['support']): void => {
  setupRouterTest();
  world.groups = groups;
  setFeedbackClock(() => NOW);
  process.env.AUDIT_TABLE_NAME = 'audit';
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
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
};

export const teardownFeedbackTest = (): void => {
  setFeedbackClock(undefined);
  teardownRouterTest();
};

export interface CallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** Token groups of the caller (default: the live groups of `world`). */
  claimGroups?: string[];
  pathParameters?: Record<string, string>;
}

/** Calls the handler through the real platform chain as the caller `SUB` (JWT claims, session guard, staff guard). */
export const makeFeedbackCall =
  (handler: (event: never, context: never) => Promise<unknown>) =>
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
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }) as never,
      lambdaContext() as never,
    ).then(asStructured);

export const itemPath = (id = FB, user = REPORTER): string => `/v1/admin/feedback/${user}/${id}`;

/** Audit entries written so far (`PutItem` on the audit table, plain or inside a transaction). */
export const auditItemsOf = (
  puts: readonly { args: readonly unknown[] }[],
  transactions: readonly { args: readonly unknown[] }[] = [],
): Record<string, unknown>[] => {
  const plain = puts
    .map(
      (c) => (c.args[0] as { input: { TableName?: string; Item: Record<string, unknown> } }).input,
    )
    .filter((i) => i.TableName === 'audit')
    .map((i) => i.Item);
  const inTx = transactions.flatMap((c) => {
    const tx = (
      c.args[0] as {
        input: {
          TransactItems?: { Put?: { TableName?: string; Item: Record<string, unknown> } }[];
        };
      }
    ).input.TransactItems;
    return (tx ?? []).flatMap((t) => (t.Put?.TableName === 'audit' ? [t.Put.Item] : []));
  });
  return [...plain, ...inTx];
};

/** The feedback ids of a list response body, in order. */
export const idsOf = (body: unknown): string[] =>
  (body as { items: { feedbackId: string }[] }).items.map((i) => i.feedbackId);
