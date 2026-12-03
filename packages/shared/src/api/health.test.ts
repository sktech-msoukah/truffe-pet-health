import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HealthResponseSchema } from './health.ts';
import * as shared from '../index.ts';

// Example of paths./v1/health.get.responses.200 in contracts/openapi.yaml.
const example = {
  status: 'ok',
  service: 'truffe-pet-health',
  env: 'dev',
  version: '7c00e30',
  time: '2026-11-28T10:00:00.000Z',
};

describe('HealthResponseSchema', () => {
  it('[PLT-04] [PFR-021] accepts the contract example', () => {
    expect(HealthResponseSchema.parse(example)).toEqual(example);
    const prod = { ...example, env: 'prod', version: 'local' };
    expect(HealthResponseSchema.parse(prod)).toEqual(prod);
  });

  it('[PLT-04] [PFR-021] rejects extra keys (.strict())', () => {
    expect(HealthResponseSchema.safeParse({ ...example, region: 'eu-west-1' }).success).toBe(false);
  });

  it.each([
    ['status', 'degraded'],
    ['service', 'other'],
    ['env', 'staging'],
    ['version', ''],
    ['version', 'x'.repeat(65)],
    ['time', 'yesterday'],
  ])('[PLT-04] [PFR-021] rejects an invalid %s (%s)', (field, value) => {
    expect(HealthResponseSchema.safeParse({ ...example, [field]: value }).success).toBe(false);
  });

  it.each(Object.keys(example))('[PLT-04] [PFR-021] requires %s', (field) => {
    const sample: Record<string, unknown> = { ...example };
    delete sample[field];
    expect(HealthResponseSchema.safeParse(sample).success).toBe(false);
  });

  it('[PFR-021] mirrors components.schemas.HealthResponse (required, enums, additionalProperties)', () => {
    const json = z.toJSONSchema(HealthResponseSchema) as {
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, { const?: string; enum?: string[] }>;
    };
    expect([...json.required].sort()).toEqual(['env', 'service', 'status', 'time', 'version']);
    expect(json.additionalProperties).toBe(false);
    expect(json.properties.status?.const).toBe('ok');
    expect(json.properties.service?.const).toBe('truffe-pet-health');
    expect(json.properties.env?.enum).toEqual(['dev', 'prod']);
  });

  it('[PFR-021] is exported from the package root', () => {
    expect(shared.HealthResponseSchema).toBe(HealthResponseSchema);
  });
});
