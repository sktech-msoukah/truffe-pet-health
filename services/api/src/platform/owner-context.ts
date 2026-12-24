// Owner context for date and country rules (plan D3, A-14) [FR-051] [FR-059] [NFR-034].
// `GetItem USER#<sub>/PROFILE` projected on `timeZone, homeCountry`. NEVER cached: a home country changed a second
// ago must apply to the next request.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from './ddb.ts';

export const DEFAULT_TIME_ZONE = 'Europe/Paris';
export const DEFAULT_HOME_COUNTRY = 'FR';

export interface OwnerContext {
  timeZone: string;
  homeCountry: string;
}

const validZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export async function readOwnerContext(
  sub: string,
  options: { consistent: boolean } = { consistent: true },
): Promise<OwnerContext> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      // timeZone is a DynamoDB reserved word: it must go through an expression attribute name.
      ProjectionExpression: '#tz, homeCountry',
      ExpressionAttributeNames: { '#tz': 'timeZone' },
      ConsistentRead: options.consistent,
    }),
  );
  const item = out.Item as { timeZone?: unknown; homeCountry?: unknown } | undefined;
  return {
    timeZone: validZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    homeCountry:
      typeof item?.homeCountry === 'string' && item.homeCountry !== ''
        ? item.homeCountry
        : DEFAULT_HOME_COUNTRY,
  };
}
