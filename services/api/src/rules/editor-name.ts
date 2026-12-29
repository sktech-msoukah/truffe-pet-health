// Display name of the editor recorded as a snapshot on rules items (CL-22: the `displayName` of the editor's own
// `PROFILE`, else "Rules editor"). Back office only, never logged (CL-30). A failing read never blocks a write.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { FALLBACK_EDITOR_NAME } from './admin-view.ts';

export async function editorDisplayName(sub: string): Promise<string> {
  try {
    const out = await getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.userProfile(sub),
        ProjectionExpression: '#dn',
        ExpressionAttributeNames: { '#dn': 'displayName' },
      }),
    );
    const name: unknown = out.Item?.displayName;
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : FALLBACK_EDITOR_NAME;
  } catch {
    return FALLBACK_EDITOR_NAME;
  }
}
