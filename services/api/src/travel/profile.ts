// Caller profile for the travel routes: zone and language, read strongly consistent, never cached (010 CL-03, CL-19).
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { DEFAULT_LANG, isSupportedLang } from '@truffe-pet-health/shared/i18n/langs';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import type { TravelLang } from './view.ts';

export interface TravelProfile {
  timeZone: string;
  lang: TravelLang;
}

const validZone = (v: unknown): v is string => {
  if (typeof v !== 'string' || v === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

export async function readTravelProfile(sub: string): Promise<TravelProfile> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#tz, #lang',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#lang': 'language' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as { timeZone?: unknown; language?: unknown } | undefined;
  const lang = isSupportedLang(item?.language) ? item.language : DEFAULT_LANG;
  return {
    timeZone: validZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    lang: lang === 'en' ? 'en' : 'fr',
  };
}
