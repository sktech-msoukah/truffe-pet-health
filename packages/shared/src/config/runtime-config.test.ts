import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { APP_ENVS, RuntimeConfigSchema } from './runtime-config.ts';
import * as shared from '../index.ts';

interface JsonProperty {
  enum?: string[];
  const?: string;
  pattern?: string;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, JsonProperty>;
}

interface JsonObjectSchema {
  required: string[];
  additionalProperties: boolean;
  properties: Record<string, JsonProperty>;
}

const contract = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/000-platform-foundation/contracts/runtime-config.schema.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as JsonObjectSchema;

const valid = {
  env: 'dev',
  region: 'eu-west-1',
  apiBaseUrl: 'https://api.dev.example.org',
  webUrl: 'https://dev.example.org',
  cognito: { userPoolId: 'eu-west-1_AbC123xyz', userPoolClientId: '1a2b3c4d5e6f7g8h9i0j1k2l3m' },
  appVersion: '7c00e30',
};

describe('RuntimeConfigSchema', () => {
  it('[PFR-021] [NFR-013] accepts a valid config (domain and fallback origins)', () => {
    expect(RuntimeConfigSchema.parse(valid)).toEqual(valid);
    const fallback = {
      ...valid,
      env: 'prod',
      apiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
      webUrl: 'https://d111111abcdef8.cloudfront.net',
    };
    expect(RuntimeConfigSchema.parse(fallback)).toEqual(fallback);
  });

  it('[NFR-013] rejects any unknown key such as clientSecret (top level and cognito)', () => {
    expect(RuntimeConfigSchema.safeParse({ ...valid, clientSecret: 's3cr3t' }).success).toBe(false);
    expect(
      RuntimeConfigSchema.safeParse({
        ...valid,
        cognito: { ...valid.cognito, clientSecret: 's3cr3t' },
      }).success,
    ).toBe(false);
  });

  it.each([
    ['env', 'staging'],
    ['region', 'us-east-1'],
    ['apiBaseUrl', 'http://api.dev.example.org'],
    ['apiBaseUrl', 'https://api.dev.example.org/'],
    ['apiBaseUrl', 'https://api.dev.example.org/v1'],
    ['webUrl', 'not a url'],
    ['appVersion', ''],
    ['appVersion', 'x'.repeat(65)],
    ['cognito', { userPoolId: 'us-east-1_abc', userPoolClientId: '1a2b3c4d5e6f7g8h9i0j1k2l3m' }],
    ['cognito', { userPoolId: 'eu-west-1_abc', userPoolClientId: 'SHORT' }],
    ['cognito', { userPoolId: 'eu-west-1_abc' }],
  ])('[PFR-021] [NFR-013] rejects an invalid %s (%j)', (field, value) => {
    expect(RuntimeConfigSchema.safeParse({ ...valid, [field]: value }).success).toBe(false);
  });

  it.each(contract.required)('[PFR-021] requires %s', (field) => {
    const sample: Record<string, unknown> = { ...valid };
    delete sample[field];
    expect(RuntimeConfigSchema.safeParse(sample).success).toBe(false);
  });

  it('[PFR-021] mirrors contracts/runtime-config.schema.json (required, enums, consts, patterns, strictness)', () => {
    const zod = z.toJSONSchema(RuntimeConfigSchema) as unknown as JsonObjectSchema;
    expect([...zod.required].sort()).toEqual([...contract.required].sort());
    expect(Object.keys(zod.properties).sort()).toEqual(Object.keys(contract.properties).sort());
    expect(zod.additionalProperties).toBe(false);
    expect(zod.properties.env?.enum).toEqual(contract.properties.env?.enum);
    expect([...APP_ENVS]).toEqual(contract.properties.env?.enum);
    expect(zod.properties.region?.const).toBe(contract.properties.region?.const);
    const zodCognito = zod.properties.cognito;
    const contractCognito = contract.properties.cognito;
    expect([...(zodCognito?.required ?? [])].sort()).toEqual(
      [...(contractCognito?.required ?? [])].sort(),
    );
    expect(zodCognito?.additionalProperties).toBe(false);
    for (const key of ['userPoolId', 'userPoolClientId']) {
      expect(zodCognito?.properties?.[key]?.pattern).toBe(
        contractCognito?.properties?.[key]?.pattern,
      );
    }
  });

  it('[PFR-021] is exported from the package root', () => {
    expect(shared.RuntimeConfigSchema).toBe(RuntimeConfigSchema);
  });
});
