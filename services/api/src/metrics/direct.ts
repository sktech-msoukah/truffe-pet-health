// Direct counters for events that leave no stream record (011 CL-12, FR-206) [NFR-011].
// One best-effort `UpdateItem ADD` on `METRICS#<yyyy-mm>` (UTC month of the request). It never throws and never changes
// the caller's answer: a DynamoDB error is logged `MetricWriteFailed { metric }` only. No id, email, name or text is written.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ATTR, keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';

/** Entity type written on the first increment (same value as the stream aggregator, data-model 2.1). */
const METRIC_ENTITY_TYPE = 'MetricAggregate';

/**
 * Adds 1 to `METRICS#<current UTC month>` / `<name>#<dim>` (dim defaults to `_`).
 * Example: `incrementMetric('signups')`, `incrementMetric('travelChecks', 'quick')`.
 */
export const incrementMetric = async (name: string, dim?: string): Promise<void> => {
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const metric = dim === undefined ? name : `${name}#${dim}`;
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.metric(month, name, dim ?? '_'),
        UpdateExpression: 'ADD #v :one SET #u = :now, #et = if_not_exists(#et, :et)',
        ExpressionAttributeNames: {
          '#v': 'value',
          '#u': ATTR.UPDATED_AT,
          '#et': ATTR.ENTITY_TYPE,
        },
        ExpressionAttributeValues: {
          ':one': 1,
          ':now': now.toISOString(),
          ':et': METRIC_ENTITY_TYPE,
        },
      }),
    );
  } catch {
    logger.error('MetricWriteFailed', { metric });
  }
};
