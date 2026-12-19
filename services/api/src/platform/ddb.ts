// DynamoDB DocumentClient singleton and table names (env vars set by the CDK) [NFR-011].
// Created once per execution environment, outside the handlers.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

let docClient: DynamoDBDocumentClient | undefined;

/** The shared DocumentClient (`removeUndefinedValues`, so optional attributes can be passed as undefined). */
export const getDocClient = (): DynamoDBDocumentClient => {
  docClient ??= DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return docClient;
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

/** Main single-table name (env `MAIN_TABLE_NAME`). */
export const mainTableName = (): string => requireEnv('MAIN_TABLE_NAME');

/** Audit table name (env `AUDIT_TABLE_NAME`). */
export const auditTableName = (): string => requireEnv('AUDIT_TABLE_NAME');

/** Test helper: drops the singleton. */
export const resetDocClient = (): void => {
  docClient = undefined;
};
