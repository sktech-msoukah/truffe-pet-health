// AWS SDK v3 clients of the scanner images, created once per execution environment (outside the
// handlers) and shared by the support modules [PLT-05] [PFR-009] [PFR-012].
import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { S3Client } from '@aws-sdk/client-s3';

export const s3: S3Client = new S3Client({});

export const eventBridge: EventBridgeClient = new EventBridgeClient({});
