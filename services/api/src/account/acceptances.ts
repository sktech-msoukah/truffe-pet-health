// POST /v1/me/acceptances [US-013] [US-014] [US-010] [FR-029] [FR-031] (spec CL-03): the caller accepts the CURRENT
// version of Terms, Privacy DISC-1 or DISC-2 (007, source `ai-notice`). Each `seq` must equal the current version of its type, else 409
// `TERMS_ACCEPTANCE_REQUIRED` with the current `pending`. One transaction writes a ConsentRecord per item and sets
// `PROFILE.consents.<type> = { seq, at }` (`ADD version :1`). Already accepted: no write, 200. Declining is client-side.
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  AcceptancesRequestSchema,
  type AcceptancesRequest,
  type AcceptancesResponse,
} from '@truffe-pet-health/shared/api/account';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { currentVersion, pendingAcceptances } from '@truffe-pet-health/shared/legal/resolve';
import type { ConsentsMap } from '@truffe-pet-health/shared/legal/resolve';
import { ATTR, keys } from '@truffe-pet-health/shared/model/keys';
import { getProfile } from '../identity/profile.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { TermsAcceptanceRequiredError, UnauthorizedError } from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import {
  ACCEPTANCE_PENDING_REASON,
  CONSENTS_MISSING_REASON,
  invalidateSession,
} from '../platform/middleware/session-guard.ts';

/** Per-account limit (`acceptances-sub`, 10 per 15 minutes). */
export const ACCEPTANCES_RATE_LIMIT = {
  scope: ACCOUNT_RATE_SCOPES.acceptances,
  key: 'sub',
  ...ACCOUNT_LIMITS.acceptances,
} as const;

export const acceptancesRouteOptions = {
  allowPendingAcceptances: true,
  schemas: { body: AcceptancesRequestSchema },
  rateLimit: [ACCEPTANCES_RATE_LIMIT],
};

/** Origin of the ConsentRecord: DISC-1 at first sign-in, DISC-2 from the AI notice (007 CL-03), else an update. */
const consentSource = (docType: string): 'first-sign-in' | 'ai-notice' | 'update' =>
  docType === 'disc1' ? 'first-sign-in' : docType === 'disc2' ? 'ai-notice' : 'update';

export const acceptDocuments = async (
  sub: string,
  input: AcceptancesRequest,
  correlationId: string | undefined,
  now: Date = new Date(),
): Promise<AcceptancesResponse> => {
  const profile = await getProfile(sub);
  if (profile === undefined) {
    throw new TermsAcceptanceRequiredError({ details: { reason: CONSENTS_MISSING_REASON } });
  }
  if (profile.status !== 'active') throw new UnauthorizedError();
  const consents = (profile.consents ?? {}) as ConsentsMap;

  // One entry per type (the last wins), each against the current version (CL-03).
  const byType = new Map(input.items.map((item) => [item.docType, item.seq]));
  for (const [docType, seq] of byType) {
    if (currentVersion(docType, now)?.seq !== seq) {
      throw new TermsAcceptanceRequiredError({
        details: { reason: ACCEPTANCE_PENDING_REASON, pending: pendingAcceptances(consents, now) },
      });
    }
  }

  const toWrite = [...byType].filter(([docType, seq]) => (consents[docType]?.seq ?? 0) < seq);
  if (toWrite.length > 0) {
    const at = now.toISOString();
    const table = mainTableName();
    const names: Record<string, string> = { '#c': 'consents', '#v': ATTR.VERSION };
    const values: Record<string, unknown> = { ':one': 1 };
    const sets = toWrite.map(([docType, seq], i) => {
      names[`#t${i}`] = docType;
      values[`:a${i}`] = { seq, at };
      return `#c.#t${i} = :a${i}`;
    });
    await getDocClient().send(
      new TransactWriteCommand({
        TransactItems: [
          ...toWrite.map(([docType, seq]) => ({
            Put: {
              TableName: table,
              Item: {
                ...keys.consentRecord(sub, docType, at),
                [ATTR.ENTITY_TYPE]: 'ConsentRecord',
                docType,
                seq,
                versionLabel: currentVersion(docType, now)?.versionLabel ?? String(seq),
                lang: profile.language,
                source: consentSource(docType),
                acceptedAt: at,
              },
            },
          })),
          {
            Update: {
              TableName: table,
              Key: keys.userProfile(sub),
              UpdateExpression: `SET ${sets.join(', ')}, #u = :at ADD #v :one`,
              ConditionExpression: 'attribute_exists(PK) AND #s = :active',
              ExpressionAttributeNames: { ...names, '#u': ATTR.UPDATED_AT, '#s': 'status' },
              ExpressionAttributeValues: { ...values, ':at': at, ':active': 'active' },
            },
          },
        ],
      }),
    );
    invalidateSession(sub);
    await writeAudit({
      action: AuditAction.LEGAL_ACCEPTED,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId: correlationId ?? '',
      reason: toWrite.map(([docType, seq]) => `${docType}:${seq}`).join(','),
    });
  }

  const updated: ConsentsMap = { ...consents };
  for (const [docType, seq] of byType) {
    if ((updated[docType]?.seq ?? 0) < seq) updated[docType] = { seq };
  }
  return { pending: pendingAcceptances(updated, now) };
};

export const postAcceptances = route<undefined, undefined, AcceptancesRequest>(
  acceptancesRouteOptions,
  async ({ auth, body, correlationId }) =>
    ok(await acceptDocuments(auth.sub, body, correlationId), { correlationId }),
);
