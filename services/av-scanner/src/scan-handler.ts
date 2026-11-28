import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';

// Placeholder entry point (T028) so that scripts/bundle.ts and the image build have a target.
// The scan logic (SQS batch 1, clamd INSTREAM, tags, ScanCompleted) is implemented by T030.
export const handler = (_event: SQSEvent): Promise<SQSBatchResponse> =>
  Promise.reject(new Error('av-scanner scan-handler: not implemented (T030)'));
