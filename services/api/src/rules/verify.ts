// Mark rules verified (009 CL-22, data-model section 3 "Verification", F-03, F-07; AP-68) [US-069] [FR-203] [FR-194]. One
// `TransactWriteItems` over `main` and `audit`: a `VERIFY#` Put per rule (history, permanent), the catalogue overlay of the
// version (`SET #ver.#v = :overlay`, one document path, pinned by `catalogVersion`) and the audit entry `rules.verified`.
// Replays are found by `requestId` (Query `begins_with(SK, VERIFY#<sortKey>#<firstCode>#)`, Limit 1, strongly consistent)
// before the write and again after a stale catalogue, so two identical concurrent requests write once. The
// `ClientRequestToken` is a digest of the built request (new timestamps give a new token) and only covers the in-request
// retries of a transient cancellation. `by` / `byName` are set here, from the token and the `PROFILE`, never from the body.
import { createHash } from 'node:crypto';
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { PARIS_ZONE, todayInZone } from '@truffe-pet-health/rules-engine';
import type { RulesVersionView, VerificationRequest } from '@truffe-pet-health/shared/api/rules';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { keys, rulesVersionSortKey } from '@truffe-pet-health/shared/model/keys';
import { RULES_PACK_ID } from '@truffe-pet-health/shared/rules/limits';
import { buildAuditItem } from '../platform/audit.ts';
import { auditTableName, getDocClient, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import {
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { FALLBACK_EDITOR_NAME, stateOf, toVersionView } from './admin-view.ts';
import { readCatalog, type Catalog, type CatalogVerification } from './catalog.ts';
import { rulesNow, rulesToday } from './common.ts';
import { decodeContent, getVersion } from './repository.ts';

/** Stale-catalogue re-reads and transient retries are each bounded by this many retries. */
export const MAX_VERIFY_RETRIES = 3;

let sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));
/** Tests only: pass `undefined` to restore the real delay. */
export const setVerifySleep = (fn: ((ms: number) => Promise<void>) | undefined): void => {
  sleep = fn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
};

export interface VerifyInput {
  /** Staff `sub`, from the token. */
  sub: string;
  roles: readonly string[];
  versionId: string;
  request: VerificationRequest;
  idempotencyKey: string;
  correlationId: string;
}

export interface VerifyResult {
  view: RulesVersionView;
  replay: boolean;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The editor's display name and time zone from their `PROFILE`; fallbacks on any problem (never fails the request). */
async function readEditor(sub: string): Promise<{ name: string; zone: string }> {
  try {
    const out = await getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.userProfile(sub),
        ProjectionExpression: '#dn, #tz',
        ExpressionAttributeNames: { '#dn': 'displayName', '#tz': 'timeZone' },
      }),
    );
    const name =
      typeof out.Item?.displayName === 'string' && out.Item.displayName.trim() !== ''
        ? out.Item.displayName.trim()
        : FALLBACK_EDITOR_NAME;
    const zone = typeof out.Item?.timeZone === 'string' ? out.Item.timeZone : PARIS_ZONE;
    return { name, zone };
  } catch (err) {
    logger.warn('RulesEditorProfileUnavailable', {
      event: 'RulesEditorProfileUnavailable',
      errorName: err instanceof Error ? err.name : 'unknown',
    });
    return { name: FALLBACK_EDITOR_NAME, zone: PARIS_ZONE };
  }
}

/** The editor's local date; an unusable zone falls back to Europe/Paris. */
function localToday(zone: string, now: Date): string {
  try {
    return todayInZone(zone, now);
  } catch {
    return rulesToday(now);
  }
}

/** True when the newest `VERIFY#` item of the first rule of the version carries `requestId` (Limit 1, SC). */
async function isReplay(versionId: string, firstCode: string, requestId: string): Promise<boolean> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
      ExpressionAttributeValues: {
        ':pk': keys.rulesCatalog(RULES_PACK_ID).PK,
        ':prefix': `VERIFY#${rulesVersionSortKey(versionId)}#${firstCode}#`,
      },
      ScanIndexForward: false,
      Limit: 1,
      ConsistentRead: true,
    }),
  );
  return out.Items?.[0]?.requestId === requestId;
}

const clean = (entry: CatalogVerification): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(entry) as [string, string | undefined][])
    if (v !== undefined) out[k] = v;
  return out;
};

async function respond(versionId: string, today: string): Promise<RulesVersionView> {
  const [stored, catalog] = await Promise.all([
    getVersion(versionId, { withContent: true }),
    readCatalog({ consistent: true }),
  ]);
  if (stored === undefined) throw new NotFoundError();
  return toVersionView({ stored, content: decodeContent(stored), catalog, today });
}

/**
 * Marks the rules verified on the version in force. Errors: `NotFoundError` (unknown version), `ResourceReadOnlyError`
 * `{ reason: 'not_in_force' }` (draft, scheduled or superseded), `ServiceUnavailableError` (conflicts persist).
 */
export async function markVerified(input: VerifyInput): Promise<VerifyResult> {
  const { versionId } = input;
  const codes = [...input.request.ruleCodes].sort();
  const firstCode = codes[0]!;
  const requestId = sha256(`${input.sub}${input.idempotencyKey}`);
  const editor = await readEditor(input.sub);
  const client = getDocClient();

  for (let stale = 0; ; stale += 1) {
    const now = rulesNow();
    const today = rulesToday(now);
    const catalog: Catalog = await readCatalog({ consistent: true });

    if (await isReplay(versionId, firstCode, requestId)) {
      logger.info('RulesVerifyReplay', {
        event: 'RulesVerifyReplay',
        correlationId: input.correlationId,
        versionId,
      });
      return { view: await respond(versionId, today), replay: true };
    }

    const entry = catalog.published.find((e) => e.versionId === versionId);
    if (entry === undefined) {
      // A draft carries its last-verified dates in its content: a verification of it is refused, not unknown.
      if (catalog.draft?.versionId === versionId) {
        throw new ResourceReadOnlyError({ details: { reason: 'not_in_force' } });
      }
      throw new NotFoundError();
    }
    if (stateOf(catalog, entry, today) !== 'in_force') {
      throw new ResourceReadOnlyError({ details: { reason: 'not_in_force' } });
    }

    const stored = await getVersion(versionId, { withContent: true });
    if (stored === undefined) throw new NotFoundError();
    decodeContent(stored); // fail safe (503) on an unusable content before writing anything

    const verifiedAt = now.toISOString();
    const date = localToday(editor.zone, now);
    const fresh: Record<string, Record<string, string>> = {};
    const verifyItems = codes.map((ruleCode) => {
      fresh[ruleCode] = {
        date,
        by: input.sub,
        byName: editor.name,
        source: input.request.source,
        at: verifiedAt,
      };
      return {
        ...keys.rulesVerification(RULES_PACK_ID, versionId, ruleCode, verifiedAt),
        entityType: 'RulesVerification',
        packId: RULES_PACK_ID,
        versionId,
        ruleCode,
        date,
        by: input.sub,
        byName: editor.name,
        source: input.request.source,
        ...(input.request.note !== undefined && input.request.note !== ''
          ? { note: input.request.note }
          : {}),
        verifiedAt,
        requestId,
      };
    });
    const overlay: Record<string, Record<string, string>> = {};
    for (const [code, v] of Object.entries(catalog.verification[versionId] ?? {})) {
      if (v !== undefined) overlay[code] = clean(v);
    }
    Object.assign(overlay, fresh);

    const audit = buildAuditItem(
      {
        action: AuditAction.RULES_VERIFIED,
        actorId: input.sub,
        targetType: 'rules',
        targetId: `${RULES_PACK_ID}/${versionId}`,
        correlationId: input.correlationId,
        actorRoles: input.roles,
        details: { ruleCodes: codes.join(','), source: input.request.source },
      },
      { now },
    );

    const mainTable = mainTableName();
    const items = [
      ...verifyItems.map((Item) => ({
        Put: { TableName: mainTable, Item, ConditionExpression: 'attribute_not_exists(PK)' },
      })),
      {
        Update: {
          TableName: mainTable,
          Key: keys.rulesCatalog(RULES_PACK_ID),
          UpdateExpression: 'SET #ver.#v = :overlay, #cv = #cv + :one, #ua = :now',
          ConditionExpression: '#cv = :cv',
          ExpressionAttributeNames: {
            '#ver': 'verification',
            '#v': versionId,
            '#cv': 'catalogVersion',
            '#ua': 'updatedAt',
          },
          ExpressionAttributeValues: {
            ':overlay': overlay,
            ':one': 1,
            ':now': verifiedAt,
            ':cv': catalog.catalogVersion,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
        },
      },
      {
        Put: {
          TableName: auditTableName(),
          Item: audit,
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ];
    // F-07: a digest of the built request (the API limit is 36 characters), never of the Idempotency-Key alone.
    const token = sha256(JSON.stringify(items)).slice(0, 36);
    const command = new TransactWriteCommand({ ClientRequestToken: token, TransactItems: items });

    let outcome: 'written' | 'stale' = 'written';
    for (let attempt = 0; ; attempt += 1) {
      try {
        await client.send(command);
        break;
      } catch (err) {
        if ((err as { name?: string } | null)?.name === 'IdempotentParameterMismatchException') {
          throw new ServiceUnavailableError({ cause: err });
        }
        const reasons = cancellationReasons(err);
        if (hasRetryableCancellation(err)) {
          if (attempt >= MAX_VERIFY_RETRIES) throw new ServiceUnavailableError({ cause: err });
          await sleep(25 * 2 ** attempt);
          continue;
        }
        // The catalogue moved (or a history key collided): re-read, check the replay again, rebuild.
        if (reasons.some((r) => r.code === 'ConditionalCheckFailed')) {
          outcome = 'stale';
          break;
        }
        throw new ServiceUnavailableError({ cause: err });
      }
    }
    if (outcome === 'written') {
      logger.info('RulesVerified', {
        event: 'RulesVerified',
        correlationId: input.correlationId,
        versionId,
        ruleCodes: codes,
        count: codes.length,
      });
      return { view: await respond(versionId, today), replay: false };
    }
    if (stale >= MAX_VERIFY_RETRIES) {
      logger.error('RulesVerifyConflict', {
        event: 'RulesVerifyConflict',
        correlationId: input.correlationId,
        versionId,
      });
      throw new ServiceUnavailableError();
    }
  }
}
