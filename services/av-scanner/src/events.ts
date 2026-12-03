// ScanCompleted publisher [PLT-05] [PFR-012] (ADR-0009 §5, data-model §3, CF-1).
// Every detail is validated by `ScanCompletedDetailSchema` (it must carry `env`) before PutEvents
// on the default bus.
import { PutEventsCommand, type EventBridgeClient } from '@aws-sdk/client-eventbridge';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
  ScanCompletedDetailSchema,
  type ScanCompletedDetail,
} from '@truffe-pet-health/shared/events/scan-completed';
import { eventBridge } from './clients.ts';
import { EventPublishError, InvalidScanEventError } from './errors.ts';

/** Validates the detail, publishes it on the default bus and returns the EventBridge event id. */
export async function publishScanCompleted(
  detail: ScanCompletedDetail,
  client: EventBridgeClient = eventBridge,
): Promise<string> {
  const parsed = ScanCompletedDetailSchema.safeParse(detail);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)');
    throw new InvalidScanEventError([...new Set(paths)]);
  }
  const output = await client.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: AV_EVENT_SOURCE,
          DetailType: SCAN_COMPLETED_DETAIL_TYPE,
          Detail: JSON.stringify(parsed.data),
        },
      ],
    }),
  );
  const entry = output.Entries?.[0];
  if ((output.FailedEntryCount ?? 0) > 0 || entry?.EventId === undefined) {
    throw new EventPublishError(entry?.ErrorCode);
  }
  return entry.EventId;
}
